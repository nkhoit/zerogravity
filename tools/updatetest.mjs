/**
 * Checks that an old copy of the game finds a newer deployment, and leaves the player alone otherwise.
 *   node tools/updatetest.mjs [chrome,webkit] [only scenarios whose name contains this]
 * Builds the game twice under made-up commit SHAs and serves whichever one the scenario calls for. WebKit is Playwright's
 * build for this PC, not iOS Safari.
 */
import { spawnSync } from 'node:child_process';
import { chromium, webkit } from 'playwright-core';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';

const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-up-'));
for (const [name, sha] of [['old', OLD], ['new', NEW], ['local', '']]) {
  const env = { ...process.env, VITE_BUILD_SHA: sha };
  if (!sha) delete env.VITE_BUILD_SHA;
  const r = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', path.join(tmp, name), '--emptyOutDir', '--logLevel', 'error'], { env, stdio: 'inherit' });
  if (r.status) process.exit(1);
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json' };
/** `page` is the build the entry page comes from, `txt` is what build.txt does. With `fresh`, asking for a new address gets the new page. */
const site = { page: 'old', txt: OLD, fresh: false, entries: [], asked: 0 };
const server = http.createServer((q, r) => {
  const url = new URL(q.url, 'http://x');
  if (url.pathname === '/build.txt') {
    site.asked++;
    if (site.txt === 'offline') { q.socket.destroy(); return; }
    if (site.txt === 'slow') return;
    if (site.txt === 'missing') { r.writeHead(404, { 'Content-Type': 'text/html' }).end(NEW); return; }
    r.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache' }).end(`${site.txt}\n`);
    return;
  }
  if (url.pathname === '/away') { r.writeHead(200, { 'Content-Type': 'text/html' }).end('elsewhere'); return; }
  const entry = url.pathname === '/';
  if (entry) { site.entries.push(url.search); if (site.fresh && url.searchParams.has('v')) site.page = 'new'; }
  // Hashed files of both builds stay available, as they do in a browser's cache.
  const file = [site.page, 'old', 'new'].map((b) => path.join(tmp, b, entry ? 'index.html' : url.pathname)).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file) { r.writeHead(404).end(); return; }
  const data = fs.readFileSync(file);
  r.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-cache', ETag: `"${path.basename(path.dirname(file))}${data.length}"` }).end(data);
});
await new Promise((k) => server.listen(0, '127.0.0.1', k));
const base = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const engines = { chrome: () => chromium.launch({ channel: 'chrome', args: ['--headless=new', '--mute-audio'] }), webkit: () => webkit.launch() };
for (const engine of (process.argv[2] ?? 'chrome,webkit').split(',')) {
  const browser = await engines[engine]();
  console.log(`${engine} ${browser.version()}`);
  /** Each scenario gets a fresh session. `start` is the site it opens on. */
  const scenario = async (name, start, body) => {
    if (!name.includes(process.argv[3] ?? '')) return;
    Object.assign(site, { page: 'old', txt: OLD, fresh: false, entries: [], asked: 0 }, start);
    const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } }), page = await ctx.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const t = {
      page, ctx,
      open: (query = '?quality=low') => page.goto(base + query),
      /** Resolves once a finished game of the given build is on the page. */
      running: (sha) => page.waitForFunction((s) => window.__zg && document.querySelector('.title .build')?.textContent === `Build ${s.slice(0, 7)}`, sha, { timeout: 60000 }),
      state: () => page.evaluate(() => window.__zg.game.state + (window.__zg.game.paused ? ' paused' : '')),
      wake: () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
      show: () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))),
      settle: (ms = 900) => page.waitForTimeout(ms),
      loads: (n) => { if (site.entries.length !== n) throw new Error(`entry page loaded ${site.entries.length} times, not ${n}: ${site.entries.join(' ')}`); },
      equal: (a, b) => { if (a !== b) throw new Error(`${JSON.stringify(a)} is not ${JSON.stringify(b)}`); },
      race: async () => { await page.evaluate(() => window.__zg.game.toRace(true)); await page.waitForFunction(() => window.__zg.game.state === 'race'); },
      /** Jumps the field to the flag and waits for the results. */
      finish: async () => {
        await page.waitForFunction(() => window.__zg.game.world.time > 0.3, null, { timeout: 30000 });
        await page.evaluate(() => { const w = window.__zg.game.world, L = window.__zg.track.length; for (const s of w.ships) { s.dist += L * 3 - 500; s.lap = 3; s.lapStart = 0; s.lapTimes.push(40, 40); s.savePose(); } });
        await page.keyboard.down('w'); await page.waitForFunction(() => window.__zg.game.state === 'results', null, { timeout: 40000 }); await page.keyboard.up('w');
      },
    };
    try { await body(t); if (errors.length) throw new Error(`page error: ${errors[0]}`); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message.split('\n')[0]}`); }
    await ctx.close();
  };

  await scenario('an old copy loads the new one, once, and keeps parameters, settings and best time', { txt: NEW }, async (t) => {
    await t.page.addInitScript(() => localStorage.getItem('zerogravity.v1') ?? localStorage.setItem('zerogravity.v1', JSON.stringify({ best: 34.567, hull: 'nightjar', music: 0.35, raceTrack: 'rock' })));
    // The entry page is still the old one the first time, as when a phone takes it from its cache.
    site.fresh = true;
    await t.open('?quality=low&stats'); await t.running(NEW); await t.settle();
    t.loads(2);
    const q = await t.page.evaluate(() => { const p = new URLSearchParams(location.search), s = window.__zg.settings; return [p.get('v'), p.get('quality'), p.has('stats'), s.best, s.hull, s.music, s.raceTrack].join(); });
    t.equal(q, [NEW, 'low', true, 34.567, 'nightjar', 0.35, 'rock'].join());
  });
  await scenario('a copy that stays old is tried once, not in a loop', { txt: NEW }, async (t) => {
    await t.open(); await t.page.waitForURL((u) => u.searchParams.has('v')); await t.running(OLD); await t.settle();
    for (let i = 0; i < 3; i++) { await t.wake(); await t.settle(250); await t.show(); await t.settle(250); }
    await t.race(); await t.page.keyboard.press('Escape'); await t.page.locator('.sheet [data-a=title]').click(); await t.settle();
    t.loads(2); t.equal(await t.state(), 'title');
  });
  await scenario('waking up on the title screen loads the new one', {}, async (t) => {
    await t.open(); await t.running(OLD); await t.settle(); t.loads(1);
    Object.assign(site, { page: 'new', txt: NEW }); await t.wake(); await t.running(NEW); t.loads(2);
  });
  await scenario('so does being restored from the back/forward cache', {}, async (t) => {
    await t.open(); await t.running(OLD); await t.settle();
    Object.assign(site, { page: 'new', txt: NEW }); await t.show(); await t.running(NEW); t.loads(2);
  });
  await scenario('going back to an old copy ends on the new one', {}, async (t) => {
    await t.open(); await t.running(OLD); await t.settle(); await t.page.goto(`${base}away`);
    Object.assign(site, { page: 'new', txt: NEW }); await t.page.goBack({ waitUntil: 'commit' });
    await t.running(NEW);
    console.log(`       (going back ${site.entries.length === 2 && !site.entries[1].includes('v=') ? 'asked the server' : 'used the old page without asking, then reloaded'})`);
  });
  await scenario('nothing happens in a race, a paused race or the results; the title screen then loads it', {}, async (t) => {
    await t.open(); await t.running(OLD); await t.settle();
    await t.race(); Object.assign(site, { page: 'new', txt: NEW });
    const poke = async (want) => { t.equal(await t.state(), want); await t.wake(); await t.show(); await t.settle(); t.equal(await t.state(), want); t.loads(1); };
    await poke('race');
    await t.page.keyboard.press('Escape'); await poke('race paused');
    await t.page.keyboard.press('Escape'); await t.finish(); await poke('results'); await t.settle(600);
    await t.page.locator('.results [data-a=title]').click(); await t.running(NEW); await t.settle(); t.loads(2);
  });
  await scenario('quitting a paused race loads it too', {}, async (t) => {
    await t.open(); await t.running(OLD); await t.settle(); await t.race(); Object.assign(site, { page: 'new', txt: NEW });
    await t.page.keyboard.press('Escape'); await t.page.locator('.sheet [data-a=title]').click(); await t.running(NEW); t.loads(2);
  });
  await scenario('a new copy is not sent back when a server still names the old build', { txt: NEW }, async (t) => {
    site.fresh = true;
    await t.open(); await t.running(NEW); site.txt = OLD; for (let i = 0; i < 3; i++) { await t.wake(); await t.settle(300); } t.loads(2);
  });
  await scenario('no connection at first: it asks again a moment later', { txt: 'offline' }, async (t) => {
    await t.open(); await t.running(OLD); Object.assign(site, { page: 'new', txt: NEW }); await t.running(NEW); t.loads(2);
  });
  for (const [what, txt] of [['missing', 'missing'], ['not a commit', 'hello'], ['a web page', '<!doctype html><title>x</title>'], ['too short', 'b'.repeat(39)], ['offline', 'offline'], ['never answered', 'slow']]) {
    await scenario(`build.txt ${what}: the game starts and stays`, { txt }, async (t) => {
      await t.open(); const at = Date.now(); await t.running(OLD); const ms = Date.now() - at;
      await t.settle(4200); await t.wake(); await t.show(); await t.settle(); t.loads(1); t.equal(await t.state(), 'title');
      if (site.asked < 1) throw new Error('never asked for build.txt');
      if (ms > 20000) throw new Error(`start took ${ms} ms`);
    });
  }
  await scenario('a local build never asks', { page: 'local', txt: NEW }, async (t) => {
    await t.open(); await t.page.waitForFunction(() => window.__zg, null, { timeout: 60000 }); await t.wake(); await t.settle(); t.loads(1); t.equal(site.asked, 0);
  });
  await browser.close();
}
server.close(); server.closeAllConnections();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
