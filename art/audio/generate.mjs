/**
 * Generates raw audio takes with ElevenLabs. This runs on a developer's machine only; the game never calls it.
 *   node art/audio/generate.mjs sfx boost wallHit        named effects from prompts.json
 *   node art/audio/generate.mjs sfx boost --takes=2      extra takes
 *   node art/audio/generate.mjs music pulse              a music track
 *   node art/audio/generate.mjs status                   spend so far and what the plan has left
 *
 * The key comes from ELEVENLABS_API_KEY and is never printed or written anywhere.
 * Takes land in art/audio/takes, which is not committed. master.py turns the chosen ones into public/audio.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TAKES = path.join(HERE, 'takes');
const LEDGER = path.join(TAKES, 'ledger.json');
const API = 'https://api.elevenlabs.io';
/** Music responses carry no cost header. Measured against the usage endpoint: 346 credits for 27.7 s. */
const MUSIC_CREDITS_PER_SECOND = 12.5;
/** Hard stops for one working pass, rejected takes included. Raise them deliberately. */
const CAP = { credits: Number(process.env.AUDIO_CREDIT_CAP ?? 20000), musicSeconds: Number(process.env.AUDIO_MUSIC_CAP ?? 600) };

function key() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY;
  if (process.platform === 'win32') {
    // A key saved with "setx" is invisible to shells that were already open.
    const v = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('ELEVENLABS_API_KEY','User')"], { encoding: 'utf8' }).trim();
    if (v) return v;
  }
  throw new Error('Set ELEVENLABS_API_KEY first.');
}
const headers = { 'xi-api-key': key() };

async function subscription() {
  const r = await fetch(`${API}/v1/user/subscription`, { headers });
  if (!r.ok) throw new Error(`subscription: HTTP ${r.status}`);
  const s = await r.json();
  return { used: s.character_count, limit: s.character_limit };
}

fs.mkdirSync(TAKES, { recursive: true });
const ledger = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : { musicSeconds: 0, items: [] };
const save = () => fs.writeFileSync(LEDGER, JSON.stringify(ledger, null, 1));
save();

/** Counted from response headers: the plan balance also moves when anyone else uses the account. */
const spentCredits = () => ledger.items.reduce((t, i) => t + (i.cost || 0), 0);

async function guard(estimate, seconds = 0) {
  const spent = spentCredits();
  if (spent + estimate > CAP.credits) throw new Error(`Credit cap: ${spent} spent, ${estimate} more would pass ${CAP.credits}.`);
  if (ledger.musicSeconds + seconds > CAP.musicSeconds) throw new Error(`Music cap: ${ledger.musicSeconds} s used, ${seconds} more would pass ${CAP.musicSeconds}.`);
}

async function post(url, body) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${API}${url}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return { data: Buffer.from(await r.arrayBuffer()), cost: Number(r.headers.get('character-cost') ?? NaN), song: r.headers.get('song-id') ?? undefined, type: r.headers.get('content-type') };
    const text = (await r.text()).slice(0, 600);
    if ((r.status === 429 || r.status >= 500) && attempt < 4) { await new Promise((k) => setTimeout(k, 2500 * (attempt + 1))); continue; }
    throw new Error(`${url}: HTTP ${r.status} ${text}`);
  }
}

function nextTake(name, ext) {
  let n = 1;
  while (['wav', 'mp3', 'pcm', 'opus'].some((e) => fs.existsSync(path.join(TAKES, `${name}.${n}.${e}`)))) n++;
  return { n, file: path.join(TAKES, `${name}.${n}.${ext}`) };
}

const [mode, ...args] = process.argv.slice(2);
const names = args.filter((a) => !a.startsWith('--'));
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const defs = JSON.parse(fs.readFileSync(path.join(HERE, 'prompts.json'), 'utf8'));

if (mode === 'sfx') {
  const jobs = [];
  for (const name of names) {
    const d = defs.sfx[name];
    if (!d) throw new Error(`No effect called ${name}`);
    for (let k = 0; k < Number(opt.takes ?? 1); k++) jobs.push([name, d]);
  }
  await guard(jobs.reduce((t, [, d]) => t + d.seconds * 12, 0));
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [name, d] = job;
      const body = { text: d.prompt, duration_seconds: d.seconds, prompt_influence: d.influence ?? 0.5, loop: Boolean(d.loop), model_id: d.model ?? defs.sfxModel };
      // Looping output is only offered as MP3.
      const format = d.loop ? 'mp3_44100_128' : (opt.format ?? defs.sfxFormat);
      const r = await post(`/v1/sound-generation?output_format=${format}`, body);
      const { n, file } = nextTake(name, format.startsWith('mp3') ? 'mp3' : 'wav');
      fs.writeFileSync(file, r.data);
      ledger.items.push({ name, take: n, cost: r.cost, seconds: d.seconds });
      save();
      console.log(`${path.basename(file)}  ${r.data.length} bytes  ${r.cost} credits`);
    }
  };
  await Promise.all([worker(), worker()]);
} else if (mode === 'music') {
  for (const name of names) {
    const d = defs.music[name];
    if (!d) throw new Error(`No track called ${name}`);
    const seconds = d.chunks.reduce((t, c) => t + c.duration_ms, 0) / 1000;
    await guard(seconds * MUSIC_CREDITS_PER_SECOND, seconds);
    const format = opt.format ?? defs.musicFormat;
    // Counted before the request: a failed response may still have been billed.
    ledger.musicSeconds += seconds;
    save();
    const r = await post(`/v1/music?output_format=${format}`, { composition_plan: { chunks: d.chunks }, model_id: defs.musicModel, seed: Number(opt.seed ?? Math.floor(Math.random() * 1e9)) });
    const { n, file } = nextTake(name, r.type?.includes('mpeg') ? 'mp3' : format.startsWith('opus') ? 'opus' : 'pcm');
    fs.writeFileSync(file, r.data);
    const cost = Math.round(seconds * MUSIC_CREDITS_PER_SECOND);
    ledger.items.push({ name, take: n, cost, seconds, song: r.song });
    save();
    console.log(`${path.basename(file)}  ${r.data.length} bytes  about ${cost} credits`);
  }
} else if (mode !== 'status') {
  console.log('Usage: node art/audio/generate.mjs sfx|music|status <names> [--takes=n]');
}
const s = await subscription();
console.log(`This pass: ${spentCredits()} of ${CAP.credits} credits, ${ledger.musicSeconds.toFixed(0)} of ${CAP.musicSeconds} s of music. Plan has ${s.limit - s.used} credits left.`);
