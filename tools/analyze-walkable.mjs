// Usage: node tools/analyze-walkable.mjs <file.glb> [--filter substr] [--grid 0.5] [--mode top|all]
// Rasterizes top-facing triangles into a height grid and prints an ASCII map
// so we can see walkable floors, stairs and terrain slopes.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const args = process.argv.slice(2);
const path = args[0];
const get = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : dflt;
};
const filter = get('--filter', null);
const grid = parseFloat(get('--grid', '1'));
const mode = get('--mode', 'top'); // 'top' = only upward faces, 'all' = every face
const cap = get('--cap', null) !== null ? parseFloat(get('--cap')) : Infinity; // ignore surfaces above this y
const floorY = get('--floor', null) !== null ? parseFloat(get('--floor')) : -Infinity; // ignore surfaces below this y
const agg = get('--agg', 'max'); // 'max' = highest surface per cell, 'min' = lowest walkable surface

if (!path) {
  console.error('usage: node tools/analyze-walkable.mjs <file.glb> [--filter s] [--grid n] [--mode top|all]');
  process.exit(1);
}
const doc = await io.read(path);
const root = doc.getRoot();

function matOf(node) {
  const t = node.getTranslation();
  const r = node.getRotation();
  const s = node.getScale();
  const [x, y, z, w] = r;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz), r02 = 2 * (xz + wy);
  const r10 = 2 * (xy + wz), r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
  const r20 = 2 * (xz - wy), r21 = 2 * (yz + wx), r22 = 1 - 2 * (xx + yy);
  return [
    r00 * s[0], r10 * s[0], r20 * s[0], 0,
    r01 * s[1], r11 * s[1], r21 * s[1], 0,
    r02 * s[2], r12 * s[2], r22 * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function apply(m, v) {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
  ];
}

// Gather world-space triangles from matching meshes (filter matches any
// ancestor name too, since GLB hierarchies put names on parent groups).
const tris = [];
function walk(node, parent, pathNames) {
  const m = mul(parent, matOf(node));
  const mesh = node.getMesh();
  const names = [...pathNames, node.getName() || '', mesh ? mesh.getName() || '' : ''];
  const match = !filter || names.some((n) => n.toLowerCase().includes(filter.toLowerCase()));
  if (mesh && match) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const a = pos.getArray();
      const stride = pos.getElementSize ? pos.getElementSize() : 3;
      const idx = prim.getIndices();
      const idxArr = idx ? idx.getArray() : null;
      const count = idx ? idx.getCount() : pos.getCount();
      for (let i = 0; i < count; i++) {
        const vi = idxArr ? idxArr[i] : i;
        const p = apply(m, [a[vi * stride], a[vi * stride + 1], a[vi * stride + 2]]);
        tris.push(p);
      }
    }
  }
  for (const c of node.listChildren()) walk(c, m, names);
}
for (const n of root.listScenes().flatMap((s) => s.listChildren())) walk(n, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], []);

if (tris.length === 0) {
  console.error('no triangles matched');
  process.exit(1);
}

let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
for (const p of tris) {
  if (p[0] < minX) minX = p[0];
  if (p[0] > maxX) maxX = p[0];
  if (p[2] < minZ) minZ = p[2];
  if (p[2] > maxZ) maxZ = p[2];
  if (p[1] < minY) minY = p[1];
  if (p[1] > maxY) maxY = p[1];
}
const cols = Math.min(140, Math.ceil((maxX - minX) / grid) + 1);
const rows = Math.min(80, Math.ceil((maxZ - minZ) / (grid * (maxX - minX) / (cols - 1) || 1)) + 1);
const stepX = (maxX - minX) / (cols - 1);
const stepZ = (maxZ - minZ) / (rows - 1);

// cells: max top-surface height (mode=top) or max of any face (mode=all)
const cells = new Float64Array(cols * rows).fill(agg === 'min' ? Infinity : -Infinity);

function rasterTri(p0, p1, p2) {
  // face normal
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  const up = ny / nl;
  if (mode === 'top' && up < 0.6) return; // only surfaces you can stand on
  // apply cap to all three vertices (rough but fine for layer picking)
  if (p0[1] > cap && p1[1] > cap && p2[1] > cap) return;
  if (p0[1] < floorY && p1[1] < floorY && p2[1] < floorY) return;

  const tminx = Math.max(0, Math.floor((Math.min(p0[0], p1[0], p2[0]) - minX) / stepX));
  const tmaxx = Math.min(cols - 1, Math.ceil((Math.max(p0[0], p1[0], p2[0]) - minX) / stepX));
  const tminz = Math.max(0, Math.floor((Math.min(p0[2], p1[2], p2[2]) - minZ) / stepZ));
  const tmaxz = Math.min(rows - 1, Math.ceil((Math.max(p0[2], p1[2], p2[2]) - minZ) / stepZ));
  for (let cz = tminz; cz <= tmaxz; cz++) {
    for (let cx = tminx; cx <= tmaxx; cx++) {
      const px = minX + cx * stepX, pz = minZ + cz * stepZ;
      // barycentric inside test in XZ
      const d = (p1[2] - p2[2]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[2] - p2[2]);
      if (Math.abs(d) < 1e-12) continue;
      const w0 = ((p1[2] - p2[2]) * (px - p2[0]) + (p2[0] - p1[0]) * (pz - p2[2])) / d;
      const w1 = ((p2[2] - p0[2]) * (px - p2[0]) + (p0[0] - p2[0]) * (pz - p2[2])) / d;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
      const y = w0 * p0[1] + w1 * p1[1] + w2 * p2[1];
      const ci = cz * cols + cx;
      if (agg === 'min' ? y < cells[ci] : y > cells[ci]) cells[ci] = y;
    }
  }
}
for (let i = 0; i < tris.length; i += 3) rasterTri(tris[i], tris[i + 1], tris[i + 2]);

// ASCII render: heights quantised into characters. '.' is the lowest band so
// the ground floor never renders like an empty cell (space = truly no surface).
const chars = '.,:-=+*#%@';
console.error(`finite cells: ${[...cells].filter(isFinite).length}/${cells.length} agg=${agg}`);
let hMin = Infinity, hMax = -Infinity;
for (const v of cells) if (isFinite(v)) { if (v < hMin) hMin = v; if (v > hMax) hMax = v; }
const span = hMax - hMin || 1;
console.log(`== ${path} ${filter ? `[filter=${filter}]` : ''} ==`);
console.log(`tris=${tris.length / 3}  x ${minX.toFixed(1)}..${maxX.toFixed(1)}  y ${minY.toFixed(1)}..${maxY.toFixed(1)}  z ${minZ.toFixed(1)}..${maxZ.toFixed(1)}`);
console.log(`grid ${cols}x${rows} cell ${stepX.toFixed(2)}x${stepZ.toFixed(2)} m   height ${hMin.toFixed(1)}..${hMax.toFixed(1)}`);
console.log('    ' + Array.from({ length: cols }, (_, i) => (Math.round(minX + i * stepX) % 10 === 0 ? '|' : ' ')).join(''));
for (let cz = 0; cz < rows; cz++) {
  let line = '';
  for (let cx = 0; cx < cols; cx++) {
    const v = cells[cz * cols + cx];
    if (!isFinite(v)) line += ' ';
    else line += chars[Math.min(chars.length - 1, Math.floor(((v - hMin) / span) * (chars.length - 1)))];
  }
  console.log(String(Math.round(minZ + cz * stepZ)).padStart(4) + ' ' + line);
}
// legend
console.log('height legend: ' + chars.split('').map((c, i) => `${c}=${(hMin + (i / (chars.length - 1)) * span).toFixed(1)}`).join(' '));
