/**
 * Serves dist/ to the iOS Simulator with a probe injected, so a UI test can ask the page questions: node tools/ios/server.mjs <outDir>
 * Writes console errors, test notes and screenshots to outDir.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';

const out = process.argv[2] ?? 'ios-out', root = path.resolve('dist');
fs.mkdirSync(out, { recursive: true });
const log = (s) => { console.log(s); fs.appendFileSync(path.join(out, 'log.txt'), `${new Date().toISOString().slice(11, 19)} ${s}\n`); };
const probe = `(() => {
  const say = (s) => fetch('/__log', { method: 'POST', body: s, keepalive: true }).catch(() => {});
  for (const k of ['error', 'warn']) { const f = console[k]; console[k] = (...a) => { f.apply(console, a); say('PAGE ' + k + ' ' + a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 1500)); }; }
  addEventListener('error', (e) => say('PAGE exception ' + e.message + ' ' + (e.filename ?? '') + ':' + e.lineno));
  addEventListener('unhandledrejection', (e) => say('PAGE rejection ' + (e.reason?.stack ?? e.reason)));
  addEventListener('webglcontextlost', () => say('PAGE context lost'), true);
  sessionStorage.loads = window.__loads = Number(sessionStorage.loads ?? 0) + 1; say('PAGE load ' + window.__loads);
  window.__touches = [];
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(t, (e) => { const c = e.changedTouches[0]; window.__touches.push({ type: t, n: e.touches.length, at: c ? c.clientX + ',' + c.clientY : '' }); }, { capture: true, passive: true });
  // Only the page in front answers, so a tab left behind cannot speak for the home screen version.
  (async () => { for (;;) { try { if (document.hidden) { await new Promise((k) => setTimeout(k, 300)); continue; } const r = await fetch('/__next'); if (r.status !== 200) continue; const { id, code } = await r.json(); let v; try { v = await (0, eval)(code); } catch (e) { v = 'threw ' + e.message; } await fetch('/__answer/' + id, { method: 'POST', body: String(v) }); } catch { await new Promise((k) => setTimeout(k, 300)); } } })();
})();`;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const queue = [], answers = new Map(); let waiting = null, n = 0;
const pump = () => { if (waiting && queue.length) { const w = waiting; waiting = null; clearTimeout(w.timer); w.res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(queue.shift())); } };
const body = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/__log') { log((await body(req)).toString()); res.end(); return; }
  if (p === '/__open') { await body(req); execFile('xcrun', ['simctl', 'openurl', 'booted', 'http://localhost:4173/blank'], (e) => log(`opened ${e ?? ''}`)); res.end(); return; }
  if (p.startsWith('/__shot/')) { fs.writeFileSync(path.join(out, `${path.basename(p)}.png`), await body(req)); res.end(); return; }
  if (p === '/__eval') {
    const id = String(++n), code = (await body(req)).toString();
    const timer = setTimeout(() => { answers.delete(id); const i = queue.findIndex((q) => q.id === id); if (i >= 0) queue.splice(i, 1); res.end('timeout'); }, 25000);
    answers.set(id, (v) => { clearTimeout(timer); res.end(v); }); queue.push({ id, code }); pump(); return;
  }
  if (p === '/__next') { waiting?.res.writeHead(204).end(); const w = { res, timer: setTimeout(() => { if (waiting === w) waiting = null; res.writeHead(204).end(); }, 15000) }; waiting = w; pump(); return; }
  if (p.startsWith('/__answer/')) { const id = path.basename(p); answers.get(id)?.(await body(req)); answers.delete(id); res.end(); return; }
  if (p === '/__probe.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(probe); return; }
  if (p === '/blank') { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Before</title><script>setTimeout(() => { location.href = "/?stats"; }, 1500)</script>'); return; }
  const file = path.join(root, p === '/' ? 'index.html' : p);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { log(`404 ${p}`); res.writeHead(404).end(); return; }
  let data = fs.readFileSync(file);
  if (p === '/') data = Buffer.from(data.toString().replace('<head>', '<head><script src="/__probe.js"></script>'));
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-store' }).end(data);
}).listen(4173, () => log('serving'));
