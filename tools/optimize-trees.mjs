/**
 * One-shot: turn low_poly_tree_scene_free.glb (a laid-out showcase scene with
 * 2690 nodes) into public/models/low_poly_trees.glb containing one re-centered
 * Group per tree (`tree_0..N`), ready to scatter in IndiaWorld.
 *
 * Trees are found by seeding on tall meshes (h > 3 m), merging seeds that
 * belong to the same trunk/canopy pair, then claiming nearby parts within
 * 3.5 m XZ of any seed. Unclaimed ground debris is dropped.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { readFileSync } from 'node:fs';

const SRC = 'low_poly_tree_scene_free.glb';
const DST = 'public/models/low_poly_trees.glb';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(SRC);
const scene = doc.getRoot().listScenes()[0];

const mul = (a, b) => {
  const o = new Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
};
const invertRigid = (m) => {
  // inverse of a rotation+translation (no scale expected on the root chain)
  const rt = (x, y, z) => [
    m[0], m[4], m[8], 0,
    m[1], m[5], m[9], 0,
    m[2], m[6], m[10], 0,
    0, 0, 0, 1,
  ];
  const inv = rt();
  const tx = -(inv[0] * m[12] + inv[4] * m[13] + inv[8] * m[14]);
  const ty = -(inv[1] * m[12] + inv[5] * m[13] + inv[9] * m[14]);
  const tz = -(inv[2] * m[12] + inv[6] * m[13] + inv[10] * m[14]);
  inv[12] = tx; inv[13] = ty; inv[14] = tz;
  return inv;
};
const xf = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

// ---- collect mesh leaves with world bboxes --------------------------------
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
let deep = null;
let deepWorld = null;
const findDeep = (n, pw) => {
  const w = mul(pw, n.getMatrix());
  if (n.listChildren().length > 100) { deep = n; deepWorld = w; return; }
  for (const c of n.listChildren()) { findDeep(c, w); if (deep) return; }
};
for (const c of scene.listChildren()) findDeep(c, I);
if (!deep) throw new Error('deep node not found');

const parts = [];
const rec = (n, pw) => {
  const w = mul(pw, n.getMatrix());
  const mesh = n.getMesh();
  if (mesh) {
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9, minz = 1e9, maxz = -1e9;
    for (const p of mesh.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      if (!pos) continue;
      const arr = pos.getArray();
      const st = pos.getElementSize();
      for (let i = 0; i < pos.getCount(); i++) {
        const [wx, wy, wz] = xf(w, arr[i * st], arr[i * st + 1], arr[i * st + 2]);
        if (wx < minx) minx = wx; if (wx > maxx) maxx = wx;
        if (wy < miny) miny = wy; if (wy > maxy) maxy = wy;
        if (wz < minz) minz = wz; if (wz > maxz) maxz = wz;
      }
    }
    if (minx <= maxx) {
      parts.push({ node: n, world: w, cx: (minx + maxx) / 2, cz: (minz + maxz) / 2, h: maxy - miny });
    }
  }
  for (const c of n.listChildren()) rec(c, w);
};
for (const c of scene.listChildren()) rec(c, I);
console.log(`mesh parts: ${parts.length}`);

// ---- seed on tall parts, merge trunk/canopy pairs -------------------------
const SEED_H = 3.0;
const SEED_MERGE = 4.0;
const seeds = parts.filter((p) => p.h > SEED_H);
const isSeedSet = new Set(seeds);
const seedOf = new Map(); // seed part -> cluster index
const clusters = []; // { rep, members: Set<part> }
for (const s of seeds) {
  let merged = -1;
  for (let ci = 0; ci < clusters.length; ci++) {
    const rep = clusters[ci].rep;
    if (Math.hypot(rep.cx - s.cx, rep.cz - s.cz) < SEED_MERGE) { merged = ci; break; }
  }
  if (merged < 0) {
    clusters.push({ rep: s, members: new Set([s]) });
    seedOf.set(s, clusters.length - 1);
  } else {
    clusters[merged].members.add(s);
    seedOf.set(s, merged);
    // keep the tallest as representative
    if (s.h > clusters[merged].rep.h) clusters[merged].rep = s;
  }
}
console.log(`tree clusters: ${clusters.length}`);

// ---- claim nearby parts (within 3.5 m XZ of any SEED of the cluster) ------
const CLAIM_R = 3.5;
const claimed = new Set(seeds);
for (const p of parts) {
  if (claimed.has(p)) continue;
  let best = -1, bestD = Infinity;
  for (let ci = 0; ci < clusters.length; ci++) {
    for (const m of clusters[ci].members) {
      if (!isSeedSet.has(m)) continue; // only seed proximity (no chain bridging)
      const d = Math.hypot(p.cx - m.cx, p.cz - m.cz);
      if (d < bestD) { bestD = d; best = ci; }
    }
  }
  if (best >= 0 && bestD < CLAIM_R) {
    clusters[best].members.add(p);
    claimed.add(p);
  }
}

// ---- build one Group per cluster ------------------------------------------
const invDeep = invertRigid(deepWorld);
let treeIdx = 0;
const kept = new Set();
for (const cl of clusters) {
  if (cl.members.size < 2 && cl.rep.h < 4) continue; // lonely sliver — skip
  const group = doc.createNode(`tree_${treeIdx++}`);
  deep.addChild(group);
  // top-level members only (ancestors among members bring descendants along)
  for (const m of cl.members) {
    let anc = m.node.getParentNode();
    let underMember = false;
    while (anc) {
      for (const mm of cl.members) {
        if (mm.node === anc) { underMember = true; break; }
      }
      if (underMember) break;
      anc = anc.getParentNode();
    }
    if (underMember) continue;
    const local = mul(invDeep, m.world);
    const parent = m.node.getParentNode();
    if (parent) parent.removeChild(m.node);
    group.addChild(m.node);
    m.node.setMatrix(local);
    kept.add(m.node);
    // also keep descendants
    m.node.traverse((c) => kept.add(c));
  }
  // recenter: origin at ground, XZ centered
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxz = -1e9, minz = 1e9;
  // bbox in group space = deepWorld^-1 * member worlds — approximate with member origins' node bboxes:
  // simplest: translate group's children by measuring via getWorldMatrix after reparent
  group.setTranslation([0, 0, 0]);
}
// measure each group in world space and shift children so base/center align
for (const g of deep.listChildren()) {
  if (!g.getName().startsWith('tree_')) continue;
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9, minz = 1e9, maxz = -1e9;
  const visit = (n, pw) => {
    const w = mul(pw, n.getMatrix());
    const mesh = n.getMesh();
    if (mesh) {
      for (const p of mesh.listPrimitives()) {
        const pos = p.getAttribute('POSITION');
        if (!pos) continue;
        const arr = pos.getArray();
        const st = pos.getElementSize();
        for (let i = 0; i < pos.getCount(); i++) {
          const [wx, wy, wz] = xf(w, arr[i * st], arr[i * st + 1], arr[i * st + 2]);
          if (wx < minx) minx = wx; if (wx > maxx) maxx = wx;
          if (wy < miny) miny = wy; if (wy > maxy) maxy = wy;
          if (wz < minz) minz = wz; if (wz > maxz) maxz = wz;
        }
      }
    }
    for (const c of n.listChildren()) visit(c, w);
  };
  visit(g, deepWorld);
  if (minx > maxx) continue;
  const dx = -(minx + maxx) / 2;
  const dy = -miny;
  const dz = -(minz + maxz) / 2;
  // shift all direct children so the whole group moves (children keep relative pose)
  for (const c of g.listChildren()) {
    const m = c.getMatrix();
    // group is identity; child local == world offset from deepWorld — apply in deepWorld space:
    // new child world should be old + (dx,dy,dz) in WORLD space.
    // child world = deepWorld * childLocal ⇒ want deepWorld * childLocal' = T * deepWorld * childLocal
    // ⇒ childLocal' = inv(deepWorld) * T * deepWorld * childLocal
    const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1];
    const shifted = mul(invDeep, mul(T, mul(deepWorld, m)));
    c.setMatrix(shifted);
  }
  g.setTranslation([0, 0, 0]);
}

// ---- drop unclaimed parts --------------------------------------------------
for (const c of [...deep.listChildren()]) {
  if (c.getName().startsWith('tree_')) continue;
  let keep = false;
  c.traverse((n) => { if (kept.has(n)) keep = true; });
  if (!keep) deep.removeChild(c);
}
console.log(`built ${treeIdx} tree group(s)`);

// ---- textures --------------------------------------------------------------
for (const tex of doc.getRoot().listTextures()) {
  const img = Buffer.from(tex.getImage());
  const meta = await sharp(img).metadata();
  const hasAlpha = Boolean(meta.hasAlpha);
  let out;
  if (hasAlpha) {
    out = await sharp(img).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer();
    tex.setMimeType('image/png');
  } else {
    out = await sharp(img).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    tex.setMimeType('image/jpeg');
  }
  tex.setImage(out);
}

const { weld, prune } = await import('@gltf-transform/functions');
await doc.transform(weld(), prune());
await io.write(DST, doc);
console.log(`wrote ${DST} (${(readFileSync(DST).length / 1e6).toFixed(2)}MB)`);
