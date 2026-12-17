// Usage: node tools/inspect-glb.mjs <file.glb> [--deep]
// Prints the node hierarchy with local transforms and world-space bounds so
// we can place colliders (walls, floors, stairs) precisely.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune } from '@gltf-transform/functions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const path = process.argv[2];
if (!path) {
  console.error('usage: node tools/inspect-glb.mjs <file.glb>');
  process.exit(1);
}
const doc = await io.read(path);
const root = doc.getRoot();

// Decompose TRS into a 4x4 (column-major, glTF convention).
function matOf(node) {
  const t = node.getTranslation();
  const r = node.getRotation(); // [x,y,z,w]
  const s = node.getScale();
  const [x, y, z, w] = r;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  // rotation matrix
  const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz), r02 = 2 * (xz + wy);
  const r10 = 2 * (xy + wz), r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
  const r20 = 2 * (xz - wy), r21 = 2 * (yz + wx), r22 = 1 - 2 * (xx + yy);
  // M = T * R * S (column-major array of 16)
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

function nodeBounds(node, parent) {
  const mesh = node.getMesh();
  if (!mesh) return null;
  const m = mul(parent, matOf(node));
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let verts = 0;
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const a = pos.getArray();
    const stride = pos.getElementSize ? pos.getElementSize() : 3;
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.getCount(); i++) {
      for (let k = 0; k < 3; k++) {
        const v = a[i * stride + k];
        if (v < mn[k]) mn[k] = v;
        if (v > mx[k]) mx[k] = v;
      }
    }
    verts += pos.getCount();
    // 8 corners of the accessor AABB transformed through the matrix
    for (let i = 0; i < 8; i++) {
      const c = [
        i & 1 ? mx[0] : mn[0],
        i & 2 ? mx[1] : mn[1],
        i & 4 ? mx[2] : mn[2],
      ];
      const p = apply(m, c);
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    }
  }
  if (!isFinite(min[0])) return null;
  return { min, max, verts, material: mesh.listPrimitives()[0]?.getMaterial()?.getName() || '' };
}

let totalVerts = 0;
function walk(node, parent, depth) {
  const m = mul(parent, matOf(node));
  const b = nodeBounds(node, parent);
  const t = node.getTranslation();
  const s = node.getScale();
  const rot = node.getRotation();
  const name = node.getName() || '(unnamed)';
  if (b) {
    totalVerts += b.verts;
    console.log(
      `${'  '.repeat(depth)}${name} [mesh ${b.verts}v${b.material ? ' ' + b.material : ''}]\n` +
      `${'  '.repeat(depth)}  bounds x ${b.min[0].toFixed(1)}..${b.max[0].toFixed(1)}  y ${b.min[1].toFixed(1)}..${b.max[1].toFixed(1)}  z ${b.min[2].toFixed(1)}..${b.max[2].toFixed(1)}`,
    );
  } else {
    console.log(
      `${'  '.repeat(depth)}${name} (grp) t=(${t.map((v) => v.toFixed(2))}) s=(${s.map((v) => v.toFixed(2))})`,
    );
  }
  for (const c of node.listChildren()) walk(c, m, depth + 1);
}

console.log(`== ${path} ==`);
const roots = root.listScenes().flatMap((s) => s.listChildren());
for (const n of roots) walk(n, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
console.log(`total mesh verts: ${totalVerts}`);
