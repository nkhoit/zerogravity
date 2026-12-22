/** Regenerates public/models from the Blender scripts. Set BLENDER to override the executable. */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function find() {
  if (process.env.BLENDER) return process.env.BLENDER;
  const base = 'C:\\Program Files\\Blender Foundation';
  if (process.platform === 'win32' && existsSync(base)) {
    const v = readdirSync(base).filter((d) => d.startsWith('Blender')).sort().at(-1);
    if (v) return join(base, v, 'blender.exe');
  }
  if (process.platform === 'darwin') return '/Applications/Blender.app/Contents/MacOS/Blender';
  return 'blender';
}
const blender = find();
const only = process.argv.slice(2);
for (const name of only.length ? only : ['ships', 'world', 'world_low']) {
  console.log(`Building ${name} with ${blender}`);
  const r = spawnSync(blender, ['--background', '--factory-startup', '--python', join('art', 'blender', `${name}.py`)], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`${name} failed`); process.exit(r.status ?? 1); }
}
