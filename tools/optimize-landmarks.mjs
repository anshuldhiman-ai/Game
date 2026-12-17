/**
 * One-shot: process the three newly added landmark GLBs into public/models/:
 *   free_fire_old_peak_house_by_no_rules_yt.glb -> peak_house.glb
 *   free_fire_clocktower_3d_model_by_ffxn.glb   -> clock_tower.glb
 *   road__avenue__street.glb                    -> road_avenue.glb
 * (texture downsize to <=1024, weld + prune; no material conversion needed —
 *  none of them require unsupported extensions.)
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { readFileSync } from 'node:fs';

const JOBS = [
  ['free_fire_old_peak_house_by_no_rules_yt.glb', 'public/models/peak_house.glb'],
  ['free_fire_clocktower_3d_model_by_ffxn.glb', 'public/models/clock_tower.glb'],
  ['road__avenue__street.glb', 'public/models/road_avenue.glb'],
];

const { weld, prune } = await import('@gltf-transform/functions');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

for (const [src, dst] of JOBS) {
  const doc = await io.read(src);
  let before = 0;
  for (const tex of doc.getRoot().listTextures()) {
    const img = Buffer.from(tex.getImage());
    before += img.length;
    const meta = await sharp(img).metadata();
    let out;
    if (meta.hasAlpha) {
      out = await sharp(img).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer();
      tex.setMimeType('image/png');
    } else {
      out = await sharp(img).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
      tex.setMimeType('image/jpeg');
    }
    tex.setImage(out);
  }
  await doc.transform(weld(), prune());
  await io.write(dst, doc);
  console.log(`${src}: textures ${(before / 1e6).toFixed(0)}MB -> ${dst} (${(readFileSync(dst).length / 1e6).toFixed(2)}MB)`);
}
