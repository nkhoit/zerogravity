/**
 * Renders a clip from real gameplay frames, HUD included: node tools/clip.mjs <out.mp4> [--from=start:0.5 --sec=20 --w=1920 --h=1080 --fps=60]
 * Frames are stepped exactly, then encoded with the ffmpeg inside Blender. The clip has no sound.
 */
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const [out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('=')));
const W = +(opt.w ?? 1920), H = +(opt.h ?? 1080), fps = +(opt.fps ?? 60), sec = +(opt.sec ?? 20);
const [name, frac] = (opt.from ?? 'start:0.5').split(':');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-clip-')), frames = path.join(dir, 'f'); fs.mkdirSync(frames);
const ctx = await chromium.launchPersistentContext(path.join(dir, 'p'), { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio'], viewport: { width: W, height: H } });
const page = ctx.pages()[0];
await page.goto(`${opt.url ?? 'http://localhost:5173/'}?manual&quality=${opt.q ?? 'high'}`);
await page.waitForFunction(() => window.__zg, null, { timeout: 120000 });
await page.waitForTimeout(1200);
await page.evaluate(([n, f]) => {
  const { game, track } = window.__zg; const Pilot = game.world.autopilot.constructor;
  game.toRace(true); game.frame(1 / 60);
  const w = game.world; let r = 5;
  w.autopilot = new Pilot({ skill: 0.9, aggression: 0.9, bias: 0 }, () => (r = (r * 16807) % 2147483647) / 2147483647);
  if (n !== 'grid0') { const [a, b] = track.section(n); const d = a + (b - a) * f; let g = 0; while (w.player.dist < d && g++ < 60000) { w.tick(); w.onTick(1 / 240); w.events.length = 0; } game.count = 0; game.online = true; document.querySelector('.call').replaceChildren(); }
  game.hints = 2;
  for (let i = 0; i < 40; i++) game.frame(1 / 60);
}, [name, +(frac ?? 0.5)]);
const cdp = await ctx.newCDPSession(page);
for (let i = 0; i < sec * fps; i++) {
  await page.evaluate((dt) => window.__zg.game.frame(dt), 1 / fps);
  const s = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true });
  fs.writeFileSync(path.join(frames, `${String(i).padStart(5, '0')}.jpg`), Buffer.from(s.data, 'base64'));
}
await ctx.close();
const py = path.join(dir, 'enc.py');
fs.writeFileSync(py, `
import bpy, os
d=${JSON.stringify(frames)}; fs=sorted(os.listdir(d)); sc=bpy.context.scene
sc.sequence_editor_create(); se=sc.sequence_editor
strips = se.strips if hasattr(se,'strips') else se.sequences
s=strips.new_image('f', os.path.join(d,fs[0]), 1, 1)
for f in fs[1:]: s.elements.append(f)
sc.frame_start=1; sc.frame_end=len(fs); r=sc.render; r.fps=${fps}; r.resolution_x=${W}; r.resolution_y=${H}; r.resolution_percentage=100
sc.view_settings.view_transform='Standard'
if hasattr(r.image_settings,'media_type'): r.image_settings.media_type='VIDEO'
r.image_settings.file_format='FFMPEG'; r.ffmpeg.format='MPEG4'; r.ffmpeg.codec='H264'; r.ffmpeg.constant_rate_factor='HIGH'; r.ffmpeg.audio_codec='NONE'
r.filepath=${JSON.stringify(path.resolve(out))}; bpy.ops.render.render(animation=True)
`);
const blender = process.env.BLENDER ?? fs.readdirSync('C:\\Program Files\\Blender Foundation').map((v) => `C:\\Program Files\\Blender Foundation\\${v}\\blender.exe`).at(-1);
const r = spawnSync(blender, ['--background', '--factory-startup', '--python', py], { encoding: 'utf8' });
console.log((r.stdout + r.stderr).split('\n').filter((l) => /error|Traceback/i.test(l)).slice(0, 5).join('\n'), fs.existsSync(out) ? `${(fs.statSync(out).size / 1e6).toFixed(1)} MB` : 'no output');
fs.rmSync(dir, { recursive: true, force: true });
