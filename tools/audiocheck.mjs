/**
 * Records exactly what the game sends to the speakers, as WAV files, in real time and silently.
 *   node tools/audiocheck.mjs <outDir> sweep            engine alone from idle to full boost
 *   node tools/audiocheck.mjs <outDir> shots            every one-shot effect, one after another
 *   node tools/audiocheck.mjs <outDir> race[:track[:only]]   a full race; only = music, sfx or all
 *        --firefox records there instead of in Chrome
 *        --vol=0.8 uses the default sliders at that master volume, --sec stops early, --next=13,26 changes track then
 *   node tools/audiocheck.mjs <outDir> menu | results | switch
 *   node tools/audiocheck.mjs <outDir> files            loop seams and file starts, as decoded by the browser
 */
import { chromium } from 'playwright-core';
import { firefox } from './firefox.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const [out, list = 'sweep', ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('=')));
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-aud-'));
const ctx = 'firefox' in opt ? await firefox({ width: 1280, height: 720, real: true }) : await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio', '--autoplay-policy=no-user-gesture-required'], viewport: { width: 1280, height: 720 } });
const page = ctx.pages()[0];
const manifest = JSON.parse(fs.readFileSync(new URL('../src/audio/manifest.json', import.meta.url), 'utf8'));
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 400)); });
page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
await page.addInitScript(() => {
  const connect = AudioNode.prototype.connect;
  const code = 'registerProcessor("rec", class extends AudioWorkletProcessor { process(i) { const a = i[0]; if (a && a[0]) this.port.postMessage([a[0].slice(), (a[1] || a[0]).slice()]); return true; } })';
  window.__pcm = []; window.__recording = false;
  AudioNode.prototype.connect = function (d, ...a) {
    if (d instanceof AudioDestinationNode && this.context instanceof AudioContext && !this.context.__rec) {
      const c = this.context; c.__rec = true;
      c.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))).then(() => {
        const n = new AudioWorkletNode(c, 'rec', { channelCount: 2, channelCountMode: 'explicit' });
        n.port.onmessage = (e) => { if (window.__recording) window.__pcm.push(e.data); };
        connect.call(this, n); connect.call(n, c.destination); window.__recReady = true;
      });
    }
    return connect.call(this, d, ...a);
  };
  window.__take = () => {
    const p = window.__pcm; window.__pcm = []; const n = p.reduce((t, c) => t + c[0].length, 0), o = new Int16Array(n * 2); let k = 0;
    for (const [l, r] of p) for (let i = 0; i < l.length; i++) { o[k++] = Math.max(-1, Math.min(1, l[i])) * 32767; o[k++] = Math.max(-1, Math.min(1, r[i])) * 32767; }
    const b = new Uint8Array(o.buffer); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s);
  };
});
await page.goto(`${opt.url ?? 'http://localhost:5173/'}?quality=${opt.q ?? 'medium'}`);
await page.waitForFunction(() => window.__zg, null, { timeout: 60000 });
await page.keyboard.press('ArrowDown');
await page.waitForFunction(() => window.__recReady && window.__zg.game.audio.ready, null, { timeout: 20000 });
await page.waitForTimeout(1200);
const vol = (master, music, sfx) => page.evaluate((v) => { Object.assign(window.__zg.settings, v); window.__zg.game.applySettings(); }, { master, music, sfx });
const rec = (on) => page.evaluate((v) => { window.__recording = v; if (v) window.__pcm = []; }, on);
const save = async (name) => {
  await rec(false);
  const pcm = Buffer.from(await page.evaluate(() => window.__take()), 'base64');
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(path.join(out, `${name}.wav`), Buffer.concat([h, pcm]));
  console.log(`${name}.wav ${(pcm.length / 192000).toFixed(1)} s`);
};
for (const item of list.split(',')) {
  const [what, track = 'dnb', only = 'all'] = item.split(':');
  if (what === 'sweep') {
    await page.evaluate(() => { const g = window.__zg.game; g.manual = true; g.audio.setMusic('none', 0.05); }); await vol(1, 0, 1); await page.waitForTimeout(500); await rec(true);
    await page.evaluate(() => new Promise((done) => {
      const a = window.__zg.game.audio, t0 = performance.now(); let last = t0;
      const f = () => {
        const now = performance.now(), t = (now - t0) / 1000, dt = (now - last) / 1000; last = now;
        // idle 0-3, ramp 3-13, cruise 13-17, boost 17-20, back to cruise 20-24, coast down 24-28
        const boost = t > 17 && t < 20 ? Math.min(1, (t - 17) * 8) : t >= 20 ? Math.exp(-(t - 20) * 2.6) : 0;
        const speed = (t < 3 ? 0 : t < 13 ? (t - 3) / 10 : t < 24 ? 1 : Math.max(0, 1 - (t - 24) / 4)) + boost * 0.45;
        a.update(dt, { speed, throttle: t < 3 || t > 24 ? 0 : 1, boost, steer: 0, airbrake: 0, scrape: 0, tunnel: 0, airborne: 0 }, [], null);
        if (t < 28) requestAnimationFrame(f); else done();
      }; f();
    }));
    await save('sweep');
    for (const [n, s] of Object.entries({ idle: { speed: 0, throttle: 0 }, cruise: { speed: 1, throttle: 1 }, boost: { speed: 1.45, throttle: 1, boost: 1 }, scrape: { speed: 0.8, throttle: 1, scrape: 1 }, airbrake: { speed: 0.9, throttle: 1, airbrake: 1, steer: 0.5 }, tunnel: { speed: 1, throttle: 1, tunnel: 1 } })) {
      await page.evaluate((v) => { const st = { speed: 0, throttle: 0, boost: 0, steer: 0, airbrake: 0, scrape: 0, tunnel: 0, airborne: 0, ...v }; clearInterval(window.__iv); window.__iv = setInterval(() => window.__zg.game.audio.update(0.01, st, [], null), 10); }, s);
      await page.waitForTimeout(1500); await rec(true); await page.waitForTimeout(9000); await save(`hold_${n}`);
    }
    await page.evaluate(() => { clearInterval(window.__iv); window.__zg.game.manual = false; });
  } else if (what === 'shots') {
    await page.evaluate(() => { const g = window.__zg.game; g.manual = true; g.audio.setMusic('none', 0.05); g.audio.update(1, null, [], null); }); await vol(1, 0, 1); await page.waitForTimeout(900);
    for (const n of ['uiMove', 'uiSelect', 'uiBack', 'countdown', 'go', 'boost', 'boostEmpty', 'dashPad', 'wallHit', 'shipHit', 'land', 'passBy', 'lap', 'finalLap', 'overtake', 'overtaken', 'lowEnergy', 'wrecked', 'finish']) { await rec(true); await page.evaluate((s) => window.__zg.game.audio.play(s), n); await page.waitForTimeout(n === 'finish' || n === 'go' ? 4500 : 2600); await save(`shot_${n}`); }
    await rec(true); await page.evaluate(() => window.__zg.game.audio.play('rechargeLoopStart')); await page.waitForTimeout(3000); await page.evaluate(() => window.__zg.game.audio.play('rechargeLoopStop')); await page.waitForTimeout(700); await save('shot_recharge');
    await page.evaluate(() => { window.__zg.game.manual = false; });
  } else if (what === 'files') {
    // A seam is audible when it clicks or jumps in level more than the material around it does, so rank it against every other instant.
    const rows = await page.evaluate(async ({ loops, shots, music }) => {
      const rows = [], load = async (path) => new OfflineAudioContext(2, 1, 48000).decodeAudioData(await (await fetch(`./audio/${path}.mp3`)).arrayBuffer());
      const rank = (all, v) => (100 * all.filter((x) => x < v).length) / all.length;
      for (const [path, start, end] of [...Object.entries(loops).map(([n, [a, b]]) => [`sfx/${n}`, a, b]), ...Object.entries(music).map(([n, m]) => [`music/${n}`, m.start, m.end])]) {
        const buffer = await load(path), pre = Math.min(3, (end - start) / 2), c = new OfflineAudioContext(1, Math.round(96000 * pre), 48000), src = c.createBufferSource();
        src.buffer = buffer; src.loop = true; src.loopStart = start; src.loopEnd = end; src.connect(c.destination); src.start(0, end - pre);
        const x = (await c.startRendering()).getChannelData(0), W = 288, L = 2400, seam = Math.round(pre * 48000), clicks = [], steps = [];
        const click = (i) => { let m = 0; for (let k = i - W / 2; k < i + W / 2; k++) m = Math.max(m, Math.abs(x[k + 1] - 2 * x[k] + x[k - 1])); return m; };
        const db = (i) => { let e = 1e-12; for (let k = i; k < i + L; k++) e += x[k] * x[k]; return 10 * Math.log10(e / L); };
        for (let i = L; i < x.length - L - 1; i += W) if (Math.abs(i - seam) > W) { clicks.push(click(i)); steps.push(Math.abs(db(i) - db(i - L))); }
        const step = db(seam) - db(seam - L);
        rows.push({ file: path, seconds: +(end - start).toFixed(2), clickRank: +rank(clicks, click(seam)).toFixed(1), stepDb: +step.toFixed(2), stepRank: +rank(steps, Math.abs(step)).toFixed(1) });
      }
      for (const f of [...new Set(Object.values(shots).flat())]) {
        const x = (await load(`sfx/${f}`)).getChannelData(0); let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
        const n = x.length, onset = x.findIndex((v) => Math.abs(v) > peak * 0.1), first = Math.abs(x[0]) / peak, last = Math.max(...Array.from(x.subarray(n - 240), Math.abs)) / peak;
        rows.push({ file: `sfx/${f}`, seconds: +(n / 48000).toFixed(2), onsetMs: +(onset / 48).toFixed(1), firstPct: +(first * 100).toFixed(2), lastPct: +(last * 100).toFixed(2) });
      }
      return rows;
    }, manifest);
    fs.writeFileSync(path.join(out, 'files.json'), JSON.stringify(rows, null, 1)); for (const r of rows) console.log(Object.entries(r).map(([k, v]) => (k === 'file' ? v.padEnd(20) : `${k} ${v}`)).join('  '));
  } else if (what === 'race') {
    await vol(opt.vol ? +opt.vol : 1, only === 'sfx' ? 0 : opt.vol ? 0.7 : 1, only === 'music' ? 0 : opt.vol ? 0.9 : 1);
    await page.evaluate((t) => { const { game, settings } = window.__zg; settings.raceTrack = t; game.applySettings(); window.__Pilot ??= game.world.autopilot?.constructor; window.dispatchEvent(new Event('focus')); }, track);
    await page.waitForTimeout(2500); await rec(true);
    const r = await page.evaluate(([sec, next]) => new Promise((done) => {
      const { game } = window.__zg; let s = 5; game.toRace(true); game.world.autopilot = new window.__Pilot({ skill: 0.92, aggression: 0.8, bias: 0 }, () => (s = (s * 16807) % 2147483647) / 2147483647);
      const log = [], play = game.audio.play.bind(game.audio), c = game.audio.climax.bind(game.audio), t0 = performance.now(); let go = 0, end = 0;
      game.audio.play = (n, o) => { log.push([+((performance.now() - t0) / 1000).toFixed(3), n]); play(n, o); }; game.audio.climax = () => { log.push([+((performance.now() - t0) / 1000).toFixed(3), 'CLIMAX']); c(); };
      const d = []; let last = performance.now();
      const trace = [];
      const f = () => { const n = performance.now(); d.push(n - last); last = n; const w = game.world; if (w.time >= trace.length) trace.push([+((n - t0) / 1000 - w.time).toFixed(3), +w.player.dist.toFixed(1), w.time]); if (w.time >= next[0]) { next.shift(); game.nextTrack(); } if (!go && game.world.time >= 0) { go = (n - t0) / 1000; } if (!end && game.world.player.finished) end = n; if ((end && n - end > 5000) || n - t0 > sec * 1000) { delete game.audio.play; delete game.audio.climax; d.sort((a, b) => a - b); done({ go, time: game.world.player.finishTime, pos: game.world.player.position, log, trace, p50: d[d.length >> 1], p99: d[Math.floor(d.length * 0.99)], max: d.at(-1) }); } else requestAnimationFrame(f); }; requestAnimationFrame(f);
    }), [+(opt.sec ?? 170), (opt.next ?? '').split(',').filter(Boolean).map(Number)]);
    await save(`race_${track}_${only}`); fs.writeFileSync(path.join(out, `race_${track}_${only}.json`), JSON.stringify(r));
    console.log(`  go at ${r.go.toFixed(2)} s, finished P${r.pos} in ${r.time.toFixed(1)} s, frame p50 ${r.p50.toFixed(1)} p99 ${r.p99.toFixed(1)} max ${r.max.toFixed(1)} ms, ${r.log.length} sounds`);
  } else {
    await vol(1, 1, 1); await page.evaluate((s) => { const a = window.__zg.game.audio; window.__zg.game.manual = true; a.update(1, null, [], null); a.setMusic('none', 0.05); }, what); await page.waitForTimeout(800); await rec(true);
    if (what === 'switch') { await page.evaluate(async () => { const a = window.__zg.game.audio, w = (ms) => new Promise((r) => setTimeout(r, ms)); a.setRaceTrack('dnb'); await w(1500); a.setMusic('race', 0.4, 3.6); await w(6000); a.setRaceTrack('rock'); await w(4000); a.setRaceTrack('trance'); await w(4000); a.setPaused(true); await w(2500); a.setRaceTrack('dnb'); await w(3000); a.setPaused(false); await w(2000); a.climax(); await w(4000); }); }
    else { await page.evaluate((s) => window.__zg.game.audio.setMusic(s, 0.3), what); await page.waitForTimeout(what === 'menu' ? 50000 : 36000); }
    await save(what); await page.evaluate(() => { window.__zg.game.manual = false; });
  }
}
console.log(errors.length ? [...new Set(errors)].join('\n') : 'no console errors');
await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
