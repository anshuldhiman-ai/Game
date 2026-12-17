/**
 * One-shot: extract a checkpoint loop on the Yas Marina circuit mesh.
 *
 * The drivable ribbon is the layer with material PaletteMaterial002 (verified
 * via ASCII render: a closed loop spanning the circuit footprint). A greedy
 * point walk snaked along the ribbon width, so instead we:
 *   1. fit exactly like IndiaWorld.buildYasMarinaCircuit (360 m footprint,
 *      centered at world (0, -620)),
 *   2. rasterize the ribbon at 2 m cells,
 *   3. Moore-neighbor trace the outer contour of the largest component
 *      (an ordered closed curve by construction),
 *   4. resample 12 gates evenly along it and render a verification map.
 * Output: tools/yas-checkpoints.json
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const glbPath = join(root, 'public', 'models', 'yas_marina.glb');
const outPath = join(root, 'tools', 'yas-checkpoints.json');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(glbPath);
const scene = doc.getRoot().listScenes()[0];

// --- gather world-space triangles of the track ribbon layer ---------------
const TRACK_MATERIAL = 'PaletteMaterial002';
const tris = []; // [ax,ay,az, bx,by,bz, cx,cy,cz] world space
const allRaw = [];
for (const node of scene.listChildren()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const m = node.getMatrix();
  const xf = (x, y, z) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
  for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== 4) continue;
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const arr = pos.getArray();
    const stride = pos.getElementSize();
    const isTrack = (prim.getMaterial()?.getName() ?? '') === TRACK_MATERIAL;
    const verts = [];
    for (let i = 0; i < pos.getCount(); i++) {
      const w = xf(arr[i * stride], arr[i * stride + 1], arr[i * stride + 2]);
      verts.push(w);
      allRaw.push(w);
    }
    if (!isTrack) continue;
    const indices = prim.getIndices();
    if (indices) {
      const ia = indices.getArray();
      for (let i = 0; i < ia.length; i += 3) {
        tris.push([...verts[ia[i]], ...verts[ia[i + 1]], ...verts[ia[i + 2]]]);
      }
    } else {
      for (let i = 0; i + 2 < verts.length; i += 3) {
        tris.push([...verts[i], ...verts[i + 1], ...verts[i + 2]]);
      }
    }
  }
}
if (tris.length < 100) {
  console.error('too few track tris:', tris.length);
  process.exit(1);
}
console.log('track triangles:', tris.length);

// --- fit exactly like IndiaWorld.buildYasMarinaCircuit (full model box) ---
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const [x, , z] of allRaw) {
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
}
const maxHoriz = Math.max(maxX - minX, maxZ - minZ, 0.001);
const fitScale = 360 / maxHoriz;
const cx = ((minX + maxX) / 2) * fitScale;
const cz = ((minZ + maxZ) / 2) * fitScale;
const xf = ([x, y, z]) => [x * fitScale - cx, z * fitScale - cz - 620];

// --- rasterize triangle coverage at 2 m over the world footprint ----------
const CELL = 2;
const ORIGIN_X = -190, ORIGIN_Z = -810; // generous margin around the circuit
const W = Math.ceil(380 / CELL), H = Math.ceil(380 / CELL);
const occ = new Uint8Array(W * H);
const idx = (ix, iz) => iz * W + ix;
// Triangles are dense (sub-meter edges), so sample points ON each triangle
// (barycentric grid, ≤0.4 m spacing) and mark the cell containing each point.
const markTri = (ax, az, bx, bz, cxx, cz2) => {
  const maxEdge = Math.max(
    Math.hypot(bx - ax, bz - az),
    Math.hypot(cxx - ax, cz2 - az),
    Math.hypot(cxx - bx, cz2 - bz),
  );
  const n = Math.max(1, Math.min(96, Math.ceil(maxEdge / 0.4)));
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i + j <= n; i++) {
      const u = i / n, v = j / n;
      const px = ax + (bx - ax) * u + (cxx - ax) * v;
      const pz = az + (bz - az) * u + (cz2 - az) * v;
      const ix = Math.floor((px - ORIGIN_X) / CELL);
      const iz = Math.floor((pz - ORIGIN_Z) / CELL);
      if (ix >= 0 && ix < W && iz >= 0 && iz < H) occ[idx(ix, iz)] = 1;
    }
  }
};
for (const t of tris) {
  const a = xf([t[0], t[1], t[2]]);
  const b = xf([t[3], t[4], t[5]]);
  const c = xf([t[6], t[7], t[8]]);
  markTri(a[0], a[1], b[0], b[1], c[0], c[1]);
}
// fill pinholes (1-cell gaps) so the ribbon reads as solid
for (let iz = 1; iz < H - 1; iz++) {
  for (let ix = 1; ix < W - 1; ix++) {
    if (occ[idx(ix, iz)]) continue;
    let n = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) n += occ[idx(ix + dx, iz + dz)];
    if (n >= 6) occ[idx(ix, iz)] = 2; // filled
  }
}
for (let i = 0; i < occ.length; i++) if (occ[i]) occ[i] = 1;
// morphological closing (dilate then erode, 8-neighbour) bridges 1-2 cell
// gaps left by sampling so the ribbon reads as one connected band
{
  const dil = new Uint8Array(occ.length);
  for (let iz = 0; iz < H; iz++) {
    for (let ix = 0; ix < W; ix++) {
      if (!occ[idx(ix, iz)]) continue;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = ix + dx, nz = iz + dz;
          if (nx >= 0 && nx < W && nz >= 0 && nz < H) dil[idx(nx, nz)] = 1;
        }
      }
    }
  }
  for (let iz = 1; iz < H - 1; iz++) {
    for (let ix = 1; ix < W - 1; ix++) {
      if (!dil[idx(ix, iz)]) continue;
      let n = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) n += dil[idx(ix + dx, iz + dz)];
      if (n >= 6) occ[idx(ix, iz)] = 1;
      else occ[idx(ix, iz)] = 0;
    }
  }
}

// --- largest connected component (4-neighbour BFS) ------------------------
const comp = new Int32Array(W * H).fill(-1);
let bestComp = -1, bestSize = 0, compId = 0;
const queue = [];
for (let i = 0; i < occ.length; i++) {
  if (!occ[i] || comp[i] >= 0) continue;
  let size = 0;
  queue.length = 0; queue.push(i); comp[i] = compId;
  while (queue.length) {
    const c = queue.pop(); size++;
    const cx2 = c % W, cz2 = (c / W) | 0;
    const nb = [];
    if (cx2 > 0) nb.push(c - 1);
    if (cx2 < W - 1) nb.push(c + 1);
    if (cz2 > 0) nb.push(c - W);
    if (cz2 < H - 1) nb.push(c + W);
    for (const n of nb) if (occ[n] && comp[n] < 0) { comp[n] = compId; queue.push(n); }
  }
  if (size > bestSize) { bestSize = size; bestComp = compId; }
  compId++;
}
if (bestComp < 0) { console.error('no component'); process.exit(1); }
const inComp = (c) => comp[c] === bestComp;
{
  let totalOcc = 0;
  const sizes = [];
  for (let i = 0; i < occ.length; i++) if (occ[i]) totalOcc++;
  for (let id = 0; id < compId; id++) {
    let s = 0;
    for (let i = 0; i < comp.length; i++) if (comp[i] === id) s++;
    if (s) sizes.push(s);
  }
  sizes.sort((a, b) => b - a);
  console.log(`raster ${W}x${H}, occupied=${totalOcc}, components=${sizes.length}, top=${sizes.slice(0, 8).join(',')}`);
}

// --- Moore-neighbor outer contour trace ------------------------------------
// start: topmost-then-leftmost cell (its west and north neighbours are outside)
let startC = -1;
for (let iz = 0; iz < H && startC < 0; iz++) {
  for (let ix = 0; ix < W; ix++) {
    if (inComp(idx(ix, iz))) { startC = idx(ix, iz); break; }
  }
}
// DIRS clockwise in screen coords (z grows south): W NW N NE E SE S SW
const DIRS = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
const contour = [];
let cur = startC;
let bDir = 0; // direction from current cell to the backtrack cell (west of start)
let steps = 0;
const MAXG = W * H * 4;
do {
  const cx2 = cur % W, cz2 = (cur / W) | 0;
  contour.push([cx2, cz2]);
  let found = false;
  // scan neighbours clockwise starting AT the backtrack pixel (which is empty)
  for (let k = 0; k < 8; k++) {
    const d = (bDir + k) % 8;
    const nx = cx2 + DIRS[d][0], nz = cz2 + DIRS[d][1];
    if (nx < 0 || nx >= W || nz < 0 || nz >= H) continue;
    if (!inComp(idx(nx, nz))) continue;
    // new backtrack = the pixel examined just before the found one, as seen
    // from the found pixel: DIRS[d-1] - DIRS[d] (always a cardinal unit step)
    const pd = (d + 7) % 8;
    const ox = DIRS[pd][0] - DIRS[d][0];
    const oz = DIRS[pd][1] - DIRS[d][1];
    bDir = DIRS.findIndex(([dx, dz]) => dx === ox && dz === oz);
    cur = idx(nx, nz);
    found = true;
    break;
  }
  if (!found) break;
  steps++;
} while (!(cur === startC && steps > 8) && steps < MAXG);
console.log('contour points:', contour.length, 'closed:', cur === startC);
if (contour.length < 50) { console.error('contour too short'); process.exit(1); }

// simplify contour: keep every 2nd point at 2m → 4m spacing, then resample
const poly = contour.map(([ix, iz]) => [ORIGIN_X + (ix + 0.5) * CELL, ORIGIN_Z + (iz + 0.5) * CELL]);
const seg = [];
let total = 0;
for (let i = 0; i < poly.length; i++) {
  const a = poly[i], b = poly[(i + 1) % poly.length];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  seg.push(d); total += d;
}
console.log('contour length:', total.toFixed(0), 'm');

// --- resample 12 gates evenly ---------------------------------------------
const N = 12;
const gates = [];
for (let g = 0; g < N; g++) {
  const target = (total * g) / N;
  let acc = 0;
  for (let i = 0; i < seg.length; i++) {
    if (acc + seg[i] >= target) {
      const t = seg[i] > 0 ? (target - acc) / seg[i] : 0;
      const a = poly[i], b = poly[(i + 1) % poly.length];
      gates.push({ x: +(a[0] + (b[0] - a[0]) * t).toFixed(1), z: +(a[1] + (b[1] - a[1]) * t).toFixed(1) });
      break;
    }
    acc += seg[i];
  }
}

// sanity: consecutive gate spacing
let ok = true;
for (let i = 0; i < gates.length; i++) {
  const a = gates[i], b = gates[(i + 1) % gates.length];
  const d = Math.hypot(a.x - b.x, a.z - b.z);
  const expected = total / N;
  if (d > expected * 2.2 || d < expected * 0.25) {
    console.error('gate spacing anomaly', i, d.toFixed(0), 'expected ~', expected.toFixed(0));
    ok = false;
  }
}
if (!ok) process.exit(1);

// --- verification map: ribbon ., contour o, gates numbered ----------------
const map = Array.from({ length: H }, () => Array(W).fill(' '));
for (let i = 0; i < occ.length; i++) if (occ[i]) map[(i / W) | 0][i % W] = '.';
for (const [ix, iz] of contour) map[iz][ix] = 'o';
const LABELS = '0123456789AB';
gates.forEach((g, i) => {
  const ix = Math.floor((g.x - ORIGIN_X) / CELL);
  const iz = Math.floor((g.z - ORIGIN_Z) / CELL);
  if (ix >= 0 && ix < W && iz >= 0 && iz < H) map[iz][ix] = LABELS[i];
});
// print every 2nd row/col to keep it readable (4 m effective)
const lines = [];
for (let iz = 0; iz < H; iz += 2) {
  let row = '';
  for (let ix = 0; ix < W; ix += 2) row += map[iz][ix] || ' ';
  lines.push(row);
}
console.log(lines.join('\n'));

const out = {
  generatedFrom: `public/models/yas_marina.glb (${TRACK_MATERIAL})`,
  lapLengthM: Math.round(total),
  radius: 20,
  checkpoints: gates,
};
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log('wrote', outPath);
console.log(JSON.stringify(out, null, 2));
