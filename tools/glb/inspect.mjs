// Read-only GLB inspector: pass GLB paths as arguments.
// Reports structure, compression extensions, image sizes and tri counts.
import { readFileSync } from 'node:fs';

function pngSize(buf) {
  if (buf.length < 24) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

function webpSize(buf) {
  // RIFF....WEBP
  const fmt = buf.slice(12, 16).toString('latin1');
  if (fmt === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  if (fmt === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  if (fmt === 'VP8L') {
    const b = buf.readUInt32LE(21);
    return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function imageSize(buf, mime) {
  if (mime === 'image/png') return pngSize(buf);
  if (mime === 'image/jpeg') return jpegSize(buf);
  if (mime === 'image/webp') return webpSize(buf);
  return null;
}

function inspect(path) {
  const raw = readFileSync(path);
  const magic = raw.toString('latin1', 0, 4);
  if (magic !== 'glTF') { console.log(`${path}: not a GLB`); return; }
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= raw.length) {
    const len = raw.readUInt32LE(offset);
    const type = raw.toString('latin1', offset + 4, offset + 8);
    const data = raw.subarray(offset + 8, offset + 8 + len);
    if (type === 'JSON') json = JSON.parse(data.toString('utf8'));
    else if (type === 'BIN\x00') bin = data;
    offset += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) { console.log(`${path}: no JSON chunk`); return; }

  const ext = json.extensionsUsed || [];
  const bufViews = json.bufferViews || [];
  const buffers = json.buffers || [];
  const totalBuffer = buffers.reduce((s, b) => s + (b.byteLength || 0), 0);

  // triangle count
  let tris = 0, verts = 0, meshCount = (json.meshes || []).length, primCount = 0;
  for (const m of json.meshes || []) {
    for (const p of m.primitives || []) {
      primCount++;
      const acc = json.accessors?.[p.indices];
      const count = acc ? acc.count : 0;
      if (p.mode === undefined || p.mode === 4) tris += count / 3;
      else tris += count / 3;
      const pos = json.accessors?.[p.attributes?.POSITION];
      if (pos) verts += pos.count;
    }
  }

  // images
  const images = (json.images || []).map((img, idx) => {
    let bytes = 0;
    let dim = null;
    if (img.bufferView !== undefined && bin) {
      const bv = bufViews[img.bufferView];
      const start = bv.byteOffset || 0;
      const buf = bin.subarray(start, start + bv.byteLength);
      bytes = bv.byteLength;
      dim = imageSize(buf, img.mimeType);
    } else {
      bytes = -1; // external
    }
    return { idx, name: img.name || '', mime: img.mimeType || img.uri || '?', bytes, dim };
  });
  const imageBytes = images.filter((i) => i.bytes > 0).reduce((s, i) => s + i.bytes, 0);
  const maxDim = images.reduce((m, i) => Math.max(m, i.dim ? Math.max(i.dim.w, i.dim.h) : 0), 0);

  // materials / textures
  const mats = (json.materials || []).map((m) => {
    const pbr = m.pbrMetallicRoughness || {};
    const maps = ['baseColorTexture', 'metallicRoughnessTexture', 'normalTexture', 'occlusionTexture', 'emissiveTexture']
      .filter((k) => pbr[k] || m[k]);
    return { name: m.name || '', maps: maps.length, alpha: m.alphaMode || 'OPAQUE', doubleSided: !!m.doubleSided };
  });

  const anims = (json.animations || []).map((a) => a.name || 'clip');
  const nodes = (json.nodes || []).length;

  // top-level node names
  const roots = (json.scenes?.[json.scene ?? 0]?.nodes || []).map((i) => json.nodes[i]?.name || `#${i}`);

  console.log('='.repeat(70));
  console.log(path.split(/[\\/]/).pop());
  console.log(`  file: ${(raw.length / 1048576).toFixed(1)} MB   buffers: ${(totalBuffer / 1048576).toFixed(1)} MB`);
  console.log(`  extensions: ${ext.join(', ') || 'none'}`);
  console.log(`  meshes: ${meshCount} prims: ${primCount} nodes: ${nodes} verts: ${verts} tris: ${Math.round(tris)}`);
  console.log(`  materials: ${mats.length}  textures: ${(json.textures || []).length}  images: ${images.length} (embedded ${(imageBytes / 1048576).toFixed(1)} MB, max dim ${maxDim}px)`);
  console.log(`  animations: ${anims.length ? anims.join(', ') : 'none'}`);
  console.log(`  roots: ${roots.slice(0, 12).join(', ')}${roots.length > 12 ? ` …+${roots.length - 12}` : ''}`);
  const big = images.filter((i) => i.dim && Math.max(i.dim.w, i.dim.h) >= 1024)
    .sort((a, b) => b.bytes - a.bytes).slice(0, 8);
  if (big.length) {
    console.log('  largest images:');
    for (const i of big) console.log(`    ${i.dim.w}x${i.dim.h} ${(i.bytes / 1048576).toFixed(1)} MB ${i.mime} ${i.name}`);
  }
  const wheelish = (json.nodes || []).filter((n) => /wheel|tyre|tire|rim/i.test(n.name || '')).map((n) => n.name);
  console.log(`  wheel nodes: ${wheelish.length ? wheelish.slice(0, 14).join(', ') : 'none'}`);
  const doorish = (json.nodes || []).filter((n) => /door/i.test(n.name || '')).map((n) => n.name);
  console.log(`  door nodes: ${doorish.length ? doorish.slice(0, 8).join(', ') : 'none'}`);
}

for (const p of process.argv.slice(2)) {
  try { inspect(p); } catch (e) { console.log(`${p}: ERROR ${e.message}`); }
}
