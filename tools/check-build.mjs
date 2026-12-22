import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

// Exercise the actual production bundle, locally or on Azure.
const [sha, url] = process.argv.slice(2);
assert.match(sha, /^[0-9a-f]{40}$/);
const server = url ? null : await preview({ preview: { host: '127.0.0.1', port: 0 } });
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(url ?? server.resolvedUrls.local[0]);
  const waitState = state => page.waitForFunction(s => window.__zg?.game.state === s, state, { timeout: 90000 });
  await waitState('title');
  const label = page.locator('.title .build');
  assert.ok(await label.isVisible(), 'missing build label');
  assert.equal(await label.textContent(), `Build ${sha.slice(0, 7)}`);
  for (const state of ['garage', 'intro', 'race']) {
    await page.keyboard.press('Enter');
    await waitState(state);
  }
  await page.keyboard.down('w');
  await page.waitForFunction(() => window.__zg.game.world.player.speed > 0 && window.__zg.game.world.time > 0, null, { timeout: 90000 });
  await page.keyboard.up('w');
  assert.deepEqual(errors, []);
  console.log(`Build ${sha.slice(0, 7)}: title, garage, start and acceleration passed.`);
} finally {
  await browser?.close();
  await server?.close();
}
