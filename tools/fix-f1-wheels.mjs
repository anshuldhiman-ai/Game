/**
 * One-shot: round the elliptical F1 tyres in public/models/cars/f1-*.glb.
 *
 * The rendered wheels measure Y/Z = 0.85 on the sidewall primitives (the
 * "punctured" look + up/down wobble while spinning). Node scales are uniform,
 * so the ellipse lives in the geometry — normalize each wheel primitive's
 * Y/Z about its own centre, in the FILE, and print before/after ratios.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { dequantize } from '@gltf-transform/functions';

const FILES = [
  'public/models/cars/f1-redbull.glb',
  'public/models/cars/f1-audi.glb',
  'public/models/cars/f1-mercedes.glb',
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

for (const file of FILES) {
  const doc = await io.read(file);
  await doc.transform(dequantize());
  let fixed = 0;
  for (const node of doc.getRoot().listNodes()) {
    if (!/^wheel_/i.test(node.getName())) continue;
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const arr = pos.getArray();
      const st = pos.getElementSize();
      let miny = Infinity, maxy = -Infinity, minz = Infinity, maxz = -Infinity;
      for (let i = 0; i < pos.getCount(); i++) {
        const y = arr[i * st + 1];
        const z = arr[i * st + 2];
        if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (z < minz) minz = z; if (z > maxz) maxz = z;
      }
      const sizeY = maxy - miny;
      const sizeZ = maxz - minz;
      if (sizeY < 1e-6 || sizeZ < 1e-6) continue;
      const ratio = sizeY / sizeZ;
      if (Math.abs(ratio - 1) <= 0.015) continue; // already round
      const cy = (miny + maxy) / 2;
      const cz = (minz + maxz) / 2;
      // Normalise to the SMALLER axis: rounding must never make the tyre
      // bigger than the original model (growing it pushed the wheel into the
      // bodywork and sank the contact patch through the ground).
      const target = Math.min(sizeY, sizeZ);
      const kY = target / sizeY;
      const kZ = target / sizeZ;
      for (let i = 0; i < pos.getCount(); i++) {
        arr[i * st + 1] = cy + (arr[i * st + 1] - cy) * kY;
        arr[i * st + 2] = cz + (arr[i * st + 2] - cz) * kZ;
      }
      pos.setArray(arr);
      pos.needsUpdate = true;
      fixed++;
      console.log(`  ${file} ${node.getName()} prim: Y/Z ${ratio.toFixed(3)} -> ${(sizeY * kY) / (sizeZ * kZ)}`);
    }
  }
  if (fixed > 0) await io.write(file, doc);
  console.log(`${file}: ${fixed} primitive(s) rounded`);
}
