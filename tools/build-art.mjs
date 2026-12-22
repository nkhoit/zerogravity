/**
 * Regenerates public/models from the Blender scripts. Set BLENDER to override the executable.
 * `node tools/build-art.mjs phone` only repacks the phone versions, which needs no Blender.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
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
const only = process.argv.slice(2);
const blender = find();
for (const name of only.length ? only.filter((n) => n !== 'phone') : ['ships', 'world', 'world_low']) {
  console.log(`Building ${name} with ${blender}`);
  const r = spawnSync(blender, ['--background', '--factory-startup', '--python', join('art', 'blender', `${name}.py`)], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`${name} failed`); process.exit(r.status ?? 1); }
}

// Phones get half the triangles in a sixth of the bytes, or the low kit when their GPU is weak. Positions and texture coordinates stay floating point (-vpf -vtf)
// because the game reads geometry without node transforms, and -kv keeps coordinates that no texture in the file uses.
for (const [name, keep] of [['ships', '0.5'], ['world', '0.5'], ['world_low', '1']]) {
  const out = join('public', 'models', `${name}_phone.glb`);
  const r = spawnSync(process.execPath, [join('node_modules', 'gltfpack', 'cli.js'), '-i', join('public', 'models', `${name}.glb`), '-o', out,
    '-cc', '-kn', '-km', '-ke', '-kv', '-vpf', '-vtf', '-vn', '10', '-si', keep], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`${name}_phone failed`); process.exit(r.status ?? 1); }
  console.log(`${out} ${(statSync(out).size / 1e6).toFixed(2)} MB`);
}
