/**
 * Drives the installed Firefox over WebDriver BiDi, in a throwaway profile and without sound, so a Firefox in daily use is left alone.
 * Offers the small part of Playwright's page that the tools here use; Playwright itself only drives its own patched Firefox.
 *   const ctx = await firefox({ width: 2560, height: 1440 }), page = ctx.pages()[0];
 * Headless by default. That is fine for behaviour but not for speed: it draws at 60 Hz and copies every canvas frame through the CPU.
 * `real: true` opens an ordinary full-screen window on a desktop of its own (Windows only), so it runs at full speed and nobody sees it.
 * Set FIREFOX to use another executable.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXE = process.env.FIREFOX ?? { win32: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', darwin: '/Applications/Firefox.app/Contents/MacOS/firefox' }[process.platform] ?? 'firefox';
const KEYS = { Enter: '\uE007', Escape: '\uE00C', ArrowUp: '\uE013', ArrowDown: '\uE015', ArrowLeft: '\uE012', ArrowRight: '\uE014', Shift: '\uE008' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function firefox({ width = 1600, height = 900, prefs = {}, real = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-ff-')), port = await freePort();
  const all = {
    'browser.shell.checkDefaultBrowser': false, 'browser.aboutwelcome.enabled': false, 'browser.startup.page': 0, 'browser.startup.homepage_override.mstone': 'ignore',
    'datareporting.policy.dataSubmissionEnabled': false, 'toolkit.telemetry.reportingpolicy.firstRun': false, 'app.normandy.enabled': false, 'termsofuse.bypassNotification': true,
    // Everything else stays as people have it, rather than as Firefox sets itself up for automation.
    'remote.prefs.recommended': false,
    'media.volume_scale': '0.0',
    // Covered windows are throttled, and the sandboxed GPU process cannot reach a hidden desktop, which would turn WebGL off.
    ...(real ? { 'widget.windows.window_occlusion_tracking.enabled': false, 'security.sandbox.gpu.level': 0 } : {}), ...prefs,
  };
  fs.writeFileSync(path.join(dir, 'user.js'), Object.entries(all).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  const args = ['-no-remote', '-profile', dir, `--remote-debugging-port=${port}`, ...(real ? [] : ['-headless']), 'about:blank'];
  if (real) spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./hidden-desktop.ps1', import.meta.url)), '-Exe', EXE, '-Arguments', args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')], { stdio: ['ignore', 'ignore', 'inherit'] }).unref();
  else spawn(EXE, args, { stdio: 'ignore', env: { ...process.env, MOZ_HEADLESS_WIDTH: String(width), MOZ_HEADLESS_HEIGHT: String(height) } });
  // A script that dies must not leave a browser behind. What we started is only a launcher, so ask the browser itself.
  let ws = null, closed = false;
  const abandon = (e) => { if (!closed) { closed = true; console.error(e); Promise.race([send('browser.close').catch(() => {}), wait(3000)]).then(() => process.exit(1)); } };
  process.on('uncaughtException', abandon); process.on('unhandledRejection', abandon);
  for (let i = 0; i < 80 && !ws; i++) {
    await wait(250);
    ws = await new Promise((r) => { const s = new WebSocket(`ws://127.0.0.1:${port}/session`); s.onopen = () => r(s); s.onerror = () => r(null); });
  }
  if (!ws) throw new Error('Firefox did not open its debugging port');

  let n = 0;
  const open = new Map(), on = {};
  const emit = (name, v) => { for (const f of on[name] ?? []) f(v); };
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data), p = d.params;
    if (d.id !== undefined) { const q = open.get(d.id); open.delete(d.id); if (d.type === 'error') q?.no(new Error(`${d.error}: ${d.message}`)); else q?.ok(d.result); }
    else if (d.method === 'browsingContext.load') { if (!p.url.startsWith('about:')) emit('load'); }
    else if (d.method === 'network.responseCompleted') emit('response', { status: () => p.response.status, url: () => p.request.url });
    else if (d.method === 'log.entryAdded') {
      if (p.type === 'javascript') emit('pageerror', { message: String(p.text) });
      else emit('console', { type: () => ({ warn: 'warning' })[p.level] ?? p.level, text: () => String(p.text) });
    }
  };
  const send = (method, params = {}) => new Promise((ok, no) => { const id = ++n; open.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
  const { capabilities } = await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded', 'browsingContext.load', 'network.responseCompleted'] });
  const context = (await send('browsingContext.getTree')).contexts[0].context;
  const key = (type, k) => send('input.performActions', { context, actions: [{ type: 'key', id: 'keys', actions: [{ type, value: KEYS[k] ?? k }] }] });

  const page = {
    on: (name, f) => { (on[name] ??= []).push(f); },
    goto: (url) => send('browsingContext.navigate', { context, url, wait: 'complete' }),
    addInitScript: (fn) => send('script.addPreloadScript', { functionDeclaration: String(fn) }),
    setViewportSize: (viewport) => send('browsingContext.setViewport', { context, viewport, devicePixelRatio: 1 }),
    waitForTimeout: wait,
    async evaluate(fn, arg) {
      const r = await send('script.evaluate', { expression: `(async () => JSON.stringify(await (${fn})(${arg === undefined ? '' : JSON.stringify(arg)})))()`, awaitPromise: true, target: { context } });
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
      return r.result.type === 'undefined' ? undefined : JSON.parse(r.result.value);
    },
    async waitForFunction(fn, arg, { timeout = 30000 } = {}) {
      for (const end = Date.now() + timeout; Date.now() < end; await wait(30)) if (await page.evaluate(`async (a) => !!(await (${fn})(a))`, arg).catch(() => false)) return;
      throw new Error(`timed out waiting for ${fn}`);
    },
    async screenshot({ path: file }) { fs.writeFileSync(file, Buffer.from((await send('browsingContext.captureScreenshot', { context })).data, 'base64')); },
    keyboard: { down: (k) => key('keyDown', k), up: (k) => key('keyUp', k), press: async (k) => { await key('keyDown', k); await key('keyUp', k); } },
  };
  if (real) {
    const { clientWindows } = await send('browser.getClientWindows');
    await send('browser.setClientWindowState', { clientWindow: clientWindows[0].clientWindow, state: 'fullscreen' }).catch((e) => console.error(String(e)));
    await wait(800);
  }
  await page.setViewportSize({ width, height });
  // A headless window never has focus, and the game pauses without it.
  await page.addInitScript(() => { Document.prototype.hasFocus = () => true; });
  return {
    version: capabilities.browserVersion,
    pages: () => [page],
    async close() {
      closed = true;
      const gone = new Promise((r) => { ws.onclose = r; });
      send('browser.close').catch(() => {});
      await Promise.race([gone, wait(5000)]);
      ws.close();
      await wait(600);
      for (let i = 0; i < 12; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await wait(400); } }
    },
  };
}
