import { chromium } from 'playwright-core'; import fs from 'node:fs'; fs.mkdirSync('out-tmp', { recursive: true });
for (const [tag, url] of [['old', 'http://localhost:4173/'], ['new', 'http://localhost:4391/']]) {
  const b = await chromium.launch({ channel: 'chrome', args: ['--headless=new', '--mute-audio'] }); const p = await (await b.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  await p.addInitScript(() => { let r = 9; Math.random = () => (r = (r * 16807) % 2147483647) / 2147483647; window.__seed = () => { r = 9; }; });
  const labels = new Set(); await p.exposeFunction('__label', (s) => labels.add(s)); await p.addInitScript(() => new MutationObserver(() => { const t = document.querySelector('.load p')?.textContent; if (t) window.__label(t); }).observe(document, { subtree: true, childList: true, characterData: true }));
  await p.goto(`${url}?manual&quality=high`); await p.waitForFunction(() => window.__zg, null, { timeout: 90000 }); await p.waitForTimeout(1500); console.log(tag, [...labels].join(' > '));
  const shot = async (n) => { await p.waitForTimeout(2600); await p.screenshot({ path: `out-tmp/${tag}_${n}.png`, animations: 'disabled' }); };
  await p.evaluate(() => { const g = window.__zg.game; window.__P = g.world.autopilot.constructor; window.__seed(); window.__zg.stage.time = 0; g.seed = 40; g.toTitle(); for (let i = 0; i < 30; i++) g.frame(1 / 60); }); await shot('title');
  await p.evaluate(() => { const g = window.__zg.game; g.toGarage(); for (let i = 0; i < 40; i++) g.frame(1 / 60); }); await shot('garage');
  await p.evaluate(() => window.__zg.game.openSettings()); await shot('settings');
  await p.evaluate(() => { window.__seed(); const g = window.__zg.game; g.ui.closeOverlay(true); g.seed = 50; g.toRace(); for (let i = 0; i < 150; i++) g.frame(1 / 60); }); await shot('intro');
  await p.evaluate(() => { window.__seed(); window.__zg.stage.time = 0; const g = window.__zg.game; g.seed = 50; g.toRace(true); let r = 5; g.world.autopilot = new window.__P({ skill: 0.9, aggression: 0.9, bias: 0 }, () => (r = (r * 16807) % 2147483647) / 2147483647); g.hints = 2; for (let i = 0; i < 60 * 24; i++) g.frame(1 / 60); }); await shot('race');
  await p.evaluate(() => { const g = window.__zg.game; g.pause(); g.frame(1 / 60); }); await shot('pause');
  await p.evaluate(() => { const g = window.__zg.game; g.ui.closeOverlay(); for (let i = 0; i < 60 * 150 && g.state !== 'results'; i++) g.frame(1 / 60); for (let i = 0; i < 60 * 20; i++) g.frame(1 / 60); }); await shot('results'); await b.close();
}
