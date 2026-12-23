import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/700-italic.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/barlow-condensed/900-italic.css';
import './ui/style.css';
import { GameAudio } from './audio/audio.ts';
import { IOS, MOBILE, STANDALONE } from './device.ts';
import { Game } from './game.ts';
import type { QualityName } from './render/post.ts';
import { gpuName, Stage } from './render/stage.ts';
import { gpuSpeed, guessQuality } from './gpu.ts';
import { loadSettings, saveSettings } from './settings.ts';
import { Track } from './sim/track.ts';
import { Ui } from './ui/ui.ts';
import { watchForUpdate } from './update.ts';

/** Android can hide its bars and hold landscape. iPhones offer neither to a web page; there it takes the home screen. */
function goFullScreen() {
  const el = document.documentElement;
  if (!MOBILE || IOS || STANDALONE || document.fullscreenElement || !el.requestFullscreen) return;
  const lock = () => (screen.orientation as unknown as { lock?(o: string): Promise<void> }).lock?.('landscape');
  el.requestFullscreen({ navigationUI: 'hide' }).then(lock).catch(() => undefined);
}

async function boot() {
  document.documentElement.classList.toggle('mobile', MOBILE);
  const params = new URLSearchParams(location.search);
  const settings = loadSettings();
  const track = new Track();
  let game: Game;
  const checkForUpdate = watchForUpdate(() => !game || game.state === 'title');
  const audio = new GameAudio();
  const ui = new Ui(track, {
    race: () => { goFullScreen(); game.toRace(); }, garage: () => game.toGarage(), settings: () => game.openSettings(), title: () => { game.toTitle(); checkForUpdate(); },
    resume: () => game.resume(), restart: () => game.toRace(true),
    hull: () => game.changeHull(),
    view: () => ({ chase: 'close', far: 'far', nose: 'nose' })[game.stage.rig.view], nextView: () => game.nextView(),
    changed: (s, k) => { saveSettings(s); if (k === 'quality') location.reload(); else game.changed(k); },
    tick: (k) => audio.play(k === 'move' ? 'uiMove' : k === 'select' ? 'uiSelect' : 'uiBack'),
  });
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const probe = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
  if (!probe) { ui.fail('This browser or machine does not offer WebGL 2, which the game needs.'); return; }
  const gpu = gpuName(probe);
  const forced = params.get('quality') as QualityName | null;
  const quality = forced ?? (settings.quality === 'auto' ? guessQuality(gpu, MOBILE, () => gpuSpeed(probe)) : settings.quality);
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  await Promise.all(['italic 800 40px "Barlow Condensed"', '500 40px "Barlow Condensed"', '700 40px "Barlow Condensed"', 'italic 900 40px "Barlow Condensed"'].map((f) => document.fonts.load(f)));
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    game?.pause();
    // Phones take the context away when memory runs short, and may never hand it back.
    setTimeout(() => ui.lost(), 1500);
  });
  // Baked sky and lighting die with the context, and a clean start is quicker than rebuilding them.
  canvas.addEventListener('webglcontextrestored', () => location.reload());
  const stage = await Stage.create(canvas, quality, track, (f, l) => ui.progress(f, l));
  ui.progress(0.9, 'Warming the engines');
  game = new Game(stage, track, settings, audio, ui);
  game.toTitle();
  const done = await stage.warm();
  game.frame(1 / 60);
  done();
  ui.progress(1, 'Ready');
  ui.loaded();
  // Test hook: lets the capture tool drive frames deterministically.
  (window as unknown as { __zg: unknown }).__zg = { game, stage, track, settings, quality };
  if (params.get('manual') !== null) game.manual = true;
  game.start();
}

boot().catch((e) => {
  console.error(e);
  const p = document.querySelector('.load p');
  if (p) p.textContent = `Could not start: ${e instanceof Error ? e.message : e}`;
});

