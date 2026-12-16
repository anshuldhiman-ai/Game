// Report where "front" and "rear" cues sit in each model's own space.
// Usage: node tools/glb/orient.mjs <file.glb> ...
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const FRONT = /head\s*light|headlight|head_lamp|fog\s*light|foglight|grille|radiator|bonnet|hood\b|front.*lamp|license.*front|bumper.*front/i;
const REAR = /tail\s*light|taillight|tail_lamp|reverse.*light|revlight|exhaust|boot|trunk|rear.*lamp|rear.*light|rear.*bumper|diffuser|spoiler/i;

async function main() {
  for (const file of process.argv.slice(2)) {
    const doc = await io.read(file);
    const root = doc.getRoot();
    console.log('='.repeat(60));
    console.log(file.split(/[\\/]/).pop());

    const cues = [];
    const walk = (node) => {
      const m = node.getWorldMatrix();
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const label = `${prim.getMaterial()?.getName() || ''} ${prim.getName() || ''} ${node.getName()}`;
        const kind = FRONT.test(label) ? 'FRONT' : REAR.test(label) ? 'REAR' : null;
        if (!kind) continue;
        const min = pos.getMin([Infinity, Infinity, Infinity]);
        const max = pos.getMax([-Infinity, -Infinity, -Infinity]);
        const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
        const w = [
          m[0] * c[0] + m[4] * c[1] + m[8] * c[2] + m[12],
          m[1] * c[0] + m[5] * c[1] + m[9] * c[2] + m[13],
          m[2] * c[0] + m[6] * c[1] + m[10] * c[2] + m[14],
        ];
        cues.push({ kind, w, label: label.slice(0, 70) });
      }
      for (const ch of node.listChildren()) walk(ch);
    };
    for (const scene of root.listScenes()) for (const n of scene.listChildren()) walk(n);

    const front = cues.filter((c) => c.kind === 'FRONT');
    const rear = cues.filter((c) => c.kind === 'REAR');
    const avg = (list, k) => (list.length ? list.reduce((s, c) => s + c.w[k], 0) / list.length : NaN);
    console.log(`  FRONT cues: ${front.length}  avg center = (${['x', 'y', 'z'].map((a, k) => `${a}=${avg(front, k).toFixed(2)}`).join(', ')})`);
    console.log(`  REAR  cues: ${rear.length}   avg center = (${['x', 'y', 'z'].map((a, k) => `${a}=${avg(rear, k).toFixed(2)}`).join(', ')})`);
    for (const c of [...front, ...rear].slice(0, 10)) {
      console.log(`    ${c.kind.padEnd(5)} (${c.w.map((v) => v.toFixed(2)).join(',')}) ${c.label}`);
    }
    // overall bounds
    const gmin = [Infinity, Infinity, Infinity], gmax = [-Infinity, -Infinity, -Infinity];
    for (const cue of cues) { /* bounds from cues only is wrong; recompute full */ }
    // full bounds
    const bb = (node, acc) => {
      const m = node.getWorldMatrix();
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const min = pos.getMin([Infinity, Infinity, Infinity]);
        const max = pos.getMax([-Infinity, -Infinity, -Infinity]);
        for (let i = 0; i < 8; i++) {
          const x = i & 1 ? max[0] : min[0];
          const y = i & 2 ? max[1] : min[1];
          const z = i & 4 ? max[2] : min[2];
          const w = [
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14],
          ];
          for (let k = 0; k < 3; k++) {
            acc.min[k] = Math.min(acc.min[k], w[k]);
            acc.max[k] = Math.max(acc.max[k], w[k]);
          }
        }
      }
      for (const ch of node.listChildren()) bb(ch, acc);
    };
    const acc = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const scene of root.listScenes()) for (const n of scene.listChildren()) bb(n, acc);
    console.log(`  bounds min ${acc.min.map((v) => v.toFixed(2)).join(',')}  max ${acc.max.map((v) => v.toFixed(2)).join(',')}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
