/** GPU and CPU frame cost at fixed resolutions. node tools/perf.mjs [--url=] [--q=high] */
import { chromium } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const url = opt.url ?? 'http://localhost:5173/';
for (const q of (opt.q ?? 'high').split(',')) for (const [W, H] of [[2560, 1440], [3840, 2160]]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-perf-'));
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio', '--disable-gpu-vsync', '--disable-frame-rate-limit'], viewport: { width: W, height: H } });
  const page = ctx.pages()[0];
  await page.goto(`${url}?manual&quality=${q}`);
  await page.waitForFunction(() => window.__zg, null, { timeout: 120000 });
  await page.waitForTimeout(3500);
  const r = await page.evaluate(async () => {
    const { game, stage, track } = window.__zg;
    const Pilot = game.world.autopilot.constructor;
    const gl = stage.renderer.getContext();
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    game.toRace(true); game.frame(1 / 60);
    const w = game.world; w.autopilot = new Pilot({ skill: 0.93, aggression: 0.8, bias: 0 }, Math.random);
    const cpu = [], gpu = [], pend = [];
    let worst = [0, 0];
    // One lap at a simulated 120 Hz.
    for (let i = 0; i < 120 * 44; i++) {
      const qy = ext && i % 4 === 0 ? gl.createQuery() : null;
      if (qy) gl.beginQuery(ext.TIME_ELAPSED_EXT, qy);
      const t = performance.now(); game.frame(1 / 120); cpu.push(performance.now() - t);
      if (qy) { gl.endQuery(ext.TIME_ELAPSED_EXT); pend.push([qy, w.player.dist]); }
      if (i % 8 === 0) await new Promise((r) => { const m = new MessageChannel(); m.port1.onmessage = r; m.port2.postMessage(0); });
      while (pend.length && gl.getQueryParameter(pend[0][0], gl.QUERY_RESULT_AVAILABLE)) { const [k, d] = pend.shift(); const v = gl.getQueryParameter(k, gl.QUERY_RESULT) / 1e6; gpu.push(v); if (v > worst[0]) worst = [v, d % track.length]; gl.deleteQuery(k); }
    }
    const st = (a) => { a = [...a].sort((x, y) => x - y); const p = (f) => +a[Math.floor(a.length * f)]?.toFixed(2); return { p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(0.9999) }; };
    // Real presentation rate with vsync disabled.
    game.manual = false; const n0 = performance.now(); let n = 0; const dts = []; let last = n0;
    await new Promise((res) => { const f = () => { n++; dts.push(performance.now() - last); last = performance.now(); if (last - n0 > 4000) res(); else requestAnimationFrame(f); }; requestAnimationFrame(f); });
    return { gpuName: stage.gpu, target: [stage.post.hdr.width, stage.post.hdr.height], cpu: st(cpu), gpu: st(gpu), worstAt: worst.map((x) => +x.toFixed(1)), rafFps: +(n / 4).toFixed(0), rafMs: st(dts), adaptive: stage.adaptive };
  });
  console.log(q, `${W}x${H}`, JSON.stringify(r));
  await ctx.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
