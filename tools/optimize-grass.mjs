/**
 * One-shot: turn the downloaded simple_grass_chunks.glb into a browser-ready
 * public/models/grass_chunks.glb.
 *
 * The source REQUIRES KHR_materials_pbrSpecularGlossiness, which neither
 * three.js r174 nor gltf-transform supports — so step 1 rewrites the GLB's
 * JSON chunk in place (binary chunk untouched) to convert those materials to
 * metallic-roughness. Steps 2-3 then downsize the 4K textures and tidy
 * geometry through gltf-transform.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { readFileSync, writeFileSync } from 'node:fs';

const SRC = 'simple_grass_chunks.glb';
const DST = 'public/models/grass_chunks.glb';
const TMP = 'tools/.grass-patched.glb';

// ---- 0. patch spec-gloss out of the GLB JSON chunk -------------------------
function patchSpecGloss(srcPath, dstPath) {
  const buf = readFileSync(srcPath);
  const magic = buf.readUInt32LE(0);
  if (magic !== 0x46546c67) throw new Error('not a GLB');
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) throw new Error('first chunk is not JSON');
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));

  let converted = 0;
  for (const mat of json.materials ?? []) {
    const sg = mat.extensions?.KHR_materials_pbrSpecularGlossiness;
    if (!sg) continue;
    const pbr = mat.pbrMetallicRoughness ?? {};
    if (sg.diffuseFactor) pbr.baseColorFactor = sg.diffuseFactor;
    if (sg.diffuseTexture) pbr.baseColorTexture = sg.diffuseTexture;
    pbr.metallicFactor = 0;
    pbr.roughnessFactor = typeof sg.glossinessFactor === 'number' ? 1 - sg.glossinessFactor : 0.85;
    mat.pbrMetallicRoughness = pbr;
    delete mat.extensions.KHR_materials_pbrSpecularGlossiness;
    if (Object.keys(mat.extensions).length === 0) delete mat.extensions;
    converted++;
  }
  if (json.extensionsUsed) {
    json.extensionsUsed = json.extensionsUsed.filter((e) => e !== 'KHR_materials_pbrSpecularGlossiness');
    if (json.extensionsUsed.length === 0) delete json.extensionsUsed;
  }
  if (json.extensionsRequired) {
    json.extensionsRequired = json.extensionsRequired.filter((e) => e !== 'KHR_materials_pbrSpecularGlossiness');
    if (json.extensionsRequired.length === 0) delete json.extensionsRequired;
  }

  // rebuild GLB: header + JSON chunk (space-padded) + original BIN chunk
  const binOffset = 20 + jsonLen;
  const binChunk = buf.subarray(binOffset); // length+type+data of chunk 1 (and any further chunks)
  let jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const total = 12 + 8 + jsonBytes.length + binChunk.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  binChunk.copy(out, 20 + jsonBytes.length);
  writeFileSync(dstPath, out);
  console.log(`patched spec-gloss on ${converted} material(s) -> ${dstPath}`);
}

patchSpecGloss(SRC, TMP);

// ---- 1. load the patched file ----------------------------------------------
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(TMP);

// ---- 2. texture downsize ---------------------------------------------------
const textures = doc.getRoot().listTextures();
let before = 0;
for (const tex of textures) {
  const img = Buffer.from(tex.getImage());
  before += img.length;
  const meta = await sharp(img).metadata();
  const hasAlpha = Boolean(meta.hasAlpha);
  const maxDim = 1024;
  let out;
  if (hasAlpha) {
    out = await sharp(img)
      .resize(maxDim, maxDim, { fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
    tex.setMimeType('image/png');
  } else {
    out = await sharp(img)
      .resize(maxDim, maxDim, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();
    tex.setMimeType('image/jpeg');
  }
  tex.setImage(out);
  console.log(`  texture ${meta.width}x${meta.height} ${hasAlpha ? 'png' : 'jpg'} ${(img.length / 1e6).toFixed(1)}MB -> ${(out.length / 1e6).toFixed(2)}MB`);
}
console.log(`textures: ${(before / 1e6).toFixed(0)}MB raw`);

// ---- 3. geometry tidy ------------------------------------------------------
const { weld, prune } = await import('@gltf-transform/functions');
await doc.transform(weld(), prune());

await io.write(DST, doc);
const size = readFileSync(DST).length;
console.log(`wrote ${DST} (${(size / 1e6).toFixed(2)}MB)`);
