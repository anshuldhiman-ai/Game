// Dump wheel/door-related node & material names per model.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const re = /tyre|tire|wheel|rim|tread|disc|caliper|hub|alloy|spoke|fender|arch|steering|movsteer|door|axle|suspension|sidewall/i;

for (const f of process.argv.slice(2)) {
  const doc = await io.read(f);
  const root = doc.getRoot();
  console.log('==== ' + f.split(/[\\/]/).pop());
  const mats = [...new Set(root.listMaterials().map((m) => m.getName()))].filter((n) => re.test(n));
  console.log(' materials(' + mats.length + '): ' + mats.join(' | '));
  const nodes = [...new Set(root.listNodes().map((n) => n.getName()))].filter((n) => re.test(n));
  console.log(' nodes(' + nodes.length + '):');
  for (let i = 0; i < nodes.length; i += 8) console.log('   ' + nodes.slice(i, i + 8).join(' | '));
}
