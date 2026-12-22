import fs from 'node:fs';
for (const f of process.argv.slice(2)) {
  const b = fs.readFileSync(f); const len = b.readUInt32LE(12); const j = JSON.parse(b.subarray(20, 20 + len));
  console.log('==', f, (b.length/1e6).toFixed(1)+'MB', 'ext', j.extensionsUsed);
  const dump = (i, ind) => { const n = j.nodes[i]; let t = '';
    if (n.mesh !== undefined) t = j.meshes[n.mesh].primitives.map(p => `${j.materials[p.material].name}:${(j.accessors[p.indices].count/3)|0}t [${Object.keys(p.attributes).join(',')}]`).join(' | ');
    const pos = n.mesh !== undefined ? j.meshes[n.mesh].primitives.map(p=>j.accessors[p.attributes.POSITION]).reduce((a,x)=>[a[0].map((v,k)=>Math.min(v,x.min[k])),a[1].map((v,k)=>Math.max(v,x.max[k]))],[[9e9,9e9,9e9],[-9e9,-9e9,-9e9]]) : null;
    console.log(' '.repeat(ind)+n.name, t, pos ? 'bb '+pos.map(v=>v.map(x=>x.toFixed(1)).join(',')).join(' / ') : '', n.translation?'T '+n.translation.map(x=>x.toFixed(2)):'', n.scale?'S '+n.scale.map(x=>x.toFixed(2)):'', n.extras?JSON.stringify(n.extras):'');
    (n.children||[]).forEach(c => dump(c, ind+1)); };
  j.scenes[0].nodes.forEach(n => dump(n, 0));
}
