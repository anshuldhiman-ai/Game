/**
 * Offline car-model optimizer.
 *
 * Takes raw Sketchfab-style GLBs and produces game-ready assets:
 *   1. flatten        — bake node transforms, collapse hierarchy
 *   2. normalize      — rotate so the nose points +Z, scale to real metres,
 *                       rest the tyres on y = 0 (same contract the runtime
 *                       builders assume)
 *   3. wheel split    — pull wheel geometry out into wheel_fl/fr/rl/rr pivot
 *                       nodes (identity rotation, centred on each hub) so the
 *                       runtime can spin/steer them in place
 *   4. door pivots    — front doors reparented under door_l / door_r hinges
 *   5. join/weld      — merge body primitives by material (draw-call cut)
 *   6. simplify       — meshopt LOD to a per-model triangle budget
 *   7. meshopt        — EXT_meshopt_compression geometry packing
 *   8. KTX2           — UASTC for normal/ORM slots, ETC1S q255 for colour
 *                       (GPU-compressed, keeps full 4K resolution)
 *
 * Usage: node tools/glb/optimize.mjs [modelId ...]   (default: all)
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  flatten,
  join,
  weld,
  simplify,
  dedup,
  prune,
  meshopt,
  getBounds,
} from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'public', 'models', 'cars');
const TMP_DIR = path.join(ROOT, '.tmp-ext', 'cars');
const KTX_BIN = path.join(ROOT, '.tmp-ext', 'ktxsw', 'bin');
const CLI = path.join(ROOT, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js');
const MANIFEST = path.join(ROOT, 'src', 'entities', 'vehicle', 'cars.manifest.json');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
// EXT_meshopt_compression encodes at write time; sources are uncompressed.
io.registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

// ---------------------------------------------------------------------------
// Per-model configuration
// ---------------------------------------------------------------------------
const MODELS = [
  {
    id: 'fortuner',
    src: 'Car Models/2025_toyota_fortuner_sigma_4_neo_drive.glb',
    length: 4.76, // PREMIUM_SUV: 2 x half.z
    frontAxis: '+z', // boot door sits at -Z
    targetTris: 150000,
    wheelNode: /TOYOTA_FORTUNER_EX_TYRES_MESH|ALLOY_WHEELS|polySurface\d+_Tire_(Side|thread)/,
    wheelMat: /^Tire_(Side|thread)$/,
    doorMatch: /(^|[^A-Z])(RF|FL|FR|R|L)_DOOR/,
    seat: [0.38, 0.78, 0.25], // RHD driver's station
  },
  {
    id: 'scorpio',
    src: 'Car Models/2022_mahindra_scorpio-n.glb',
    length: 4.6, // BOXY_SUV: 2 x half.z
    frontAxis: '-z', // headlights at -Z
    targetTris: 130000,
    // Sketchfab suffixes put "_wheel_rf.N_0" on unrelated meshes too, so only
    // exact wheel_rf* node names are trusted (never the material names).
    wheelNode: /^wheel_rf(\.\d+)?(_wheel_rf(\.\d+)?)?(_\d+)?$/,
    doorMatch: /^(int_)?door_(lf|rf)(_|$)/,
    seat: [0.36, 0.82, 0.15], // RHD driver's station
  },
  {
    id: 'defender',
    src: 'Car Models/land_rover_defender_130_outbound_custom_2024.glb',
    length: 4.56, // OFFROADER: 2 x half.z
    frontAxis: '+z', // grille at +Z
    targetTris: 90000,
    wheelMat: /^(Tyre|Tyre_0|Blk_rim|wheel_rim|caliper)$/,
    wheelNode: /Tyre_\d+|Blk_rim|wheel_rim|caliper_\d+|20inch/,
    // Tyre_0 is the tailgate spare (centred, high up) — the centre/height
    // gates drop it automatically.
    seat: [0.42, 0.78, 0.15], // RHD driver's station
  },
  {
    id: 'alphard',
    src: 'Car Models/toyota_alphard_2025.glb',
    length: 5.0, // MPV: 2 x half.z
    frontAxis: '+x', // headlights at +X
    targetTris: 150000,
    wheelMat: /^(C_tire|TX_brake_disc|C_11CR29)$/,
    doorMatch: /FR_DOOR/, // material names: FR_DOOR_RH / FR_DOOR_LH
    seatMatch: /seat|cushion/i,
    seat: [0.55, 0.78, 0.35], // fallback if detection picks the bench row
  },
  {
    id: 'scania',
    src: 'Car Models/scania_touring_2026.glb',
    length: 11.8, // CITY_BUS: 2 x half.z
    frontAxis: '+z', // headlights at +Z
    targetTris: 130000,
    wheelMat: /^(Front_wheel|Back_wheels)$/,
    wheelNode: /front_wheel|back_wheel/i,
    splitQuadrants: { rl: 2, rr: 2 }, // twin rear axle — tyres touch, no z gap
    doorMatch: /front[\s_]?door|frontdoor|leftsidedriverdoor|driverdoor|drivers_door_panel/i,
    seat: [0.75, 1.35, 3.6], // RHD driver's station on a coach
  },
  {
    id: 'f1-redbull',
    src: 'Car Models/2026_redbull_rb22.glb',
    length: 5.2, // F1: 2 x half.z
    frontAxis: '+z', // rear light bar at -Z
    targetTris: 120000,
    wheelMat: /(wheel_hub|sidewall|tread_medium|^discs)/,
    seat: [0, 0.42, -0.05],
  },
  {
    id: 'f1-audi',
    src: 'Car Models/2026_audi_r26.glb',
    length: 5.2,
    frontAxis: '+z',
    targetTris: 120000,
    wheelMat: /(wheel_hub|sidewall|tread_medium|^discs)/,
    seat: [0, 0.42, -0.05],
  },
  {
    id: 'f1-mercedes',
    src: 'Car Models/2026_mercedes_w17.glb',
    length: 5.2,
    frontAxis: '+z',
    targetTris: 120000,
    wheelMat: /(wheel_hub|sidewall|tread_medium|^discs)/,
    seat: [0, 0.42, -0.05],
  },
  {
    id: 'rafale',
    src: 'Car Models/dassault_rafale_m_-_fighter_jet_-_free.glb',
    length: 10.8,
    frontAxis: '-x',
    targetTris: 45000,
    skipWheels: true,
    seat: [0, 1.05, 2.35],
  },
  {
    id: 'b2-bomber',
    src: 'Car Models/northrop_grumman_b-2_spirit_-_free.glb',
    length: 9.8,
    frontAxis: '+x',
    targetTris: 62000,
    skipWheels: true,
    seat: [0, 1.15, 2.25],
  },
  {
    id: 'bulldozer',
    src: 'Car Models/jcb_backhoe_loader_3cx_tractor.glb',
    length: 6.4,
    frontAxis: '+z',
    targetTris: 68000,
    skipWheels: true,
    seat: [0, 1.45, 0.25],
  },
];

// ---------------------------------------------------------------------------
// Small column-major mat4 helpers (glTF convention)
// ---------------------------------------------------------------------------
function mul(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function apply(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function rotY(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return new Float64Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}

function scaleM(s) {
  return new Float64Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
}

function translateM(x, y, z) {
  return new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

function identity() {
  return new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------
function label(node, prim) {
  const mesh = node.getMesh();
  return [
    node.getName() || '',
    mesh?.getName() || '',
    prim?.getName() || '',
    prim?.getMaterial()?.getName() || '',
  ].join(' | ');
}

function matchesAny(text, ...res) {
  return res.some((re) => re && re.test(text));
}

/** Test a regex against each name part separately (anchors stay per-name). */
function testAny(re, ...parts) {
  return Boolean(re) && parts.some((p) => typeof p === 'string' && p.length > 0 && re.test(p));
}

function countTris(doc) {
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      const n = prim.getIndices()?.getCount() ?? pos.getCount();
      tris += n / 3;
    }
  }
  return tris;
}

function countPrims(doc) {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes()) n += mesh.listPrimitives().length;
  return n;
}

function fileSize(p) {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Step: normalize — nose to +Z, metres, tyres on y = 0
// ---------------------------------------------------------------------------
function normalize(doc, cfg, report) {
  const scene = doc.getRoot().listScenes()[0];
  const b = getBounds(scene);
  const rad =
    cfg.frontAxis === '+z' ? 0 : cfg.frontAxis === '-z' ? Math.PI : cfg.frontAxis === '+x' ? -Math.PI / 2 : Math.PI / 2;
  const R = rotY(rad);

  // Rotated AABB of the original bounds.
  const rmin = [Infinity, Infinity, Infinity];
  const rmax = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? b.max[0] : b.min[0];
    const y = i & 2 ? b.max[1] : b.min[1];
    const z = i & 4 ? b.max[2] : b.min[2];
    const w = apply(R, x, y, z);
    for (let k = 0; k < 3; k++) {
      rmin[k] = Math.min(rmin[k], w[k]);
      rmax[k] = Math.max(rmax[k], w[k]);
    }
  }
  const sizeZ = rmax[2] - rmin[2];
  const s = sizeZ > 1e-6 ? cfg.length / sizeZ : 1;
  const tx = (-s * (rmin[0] + rmax[0])) / 2;
  const ty = -s * rmin[1];
  const tz = (-s * (rmin[2] + rmax[2])) / 2;
  const N = mul(translateM(tx, ty, tz), mul(scaleM(s), R));

  for (const node of scene.listChildren()) {
    node.setMatrix(mul(N, node.getMatrix()));
  }
  scene.updateWorldMatrix?.(true);

  const nb = getBounds(scene);
  report.normalized = {
    size: [nb.max[0] - nb.min[0], nb.max[1] - nb.min[1], nb.max[2] - nb.min[2]].map((v) => +v.toFixed(3)),
    min: nb.min.map((v) => +v.toFixed(3)),
    max: nb.max.map((v) => +v.toFixed(3)),
    scale: +s.toFixed(4),
  };
}

/** 1-D k-means over triangle centroids on Z. */
function kMeansZ(items, k, q) {
  const zs = items.map((i) => i.cz).sort((a, b) => a - b);
  const centers = [];
  for (let i = 0; i < k; i++) centers.push(zs[Math.floor(((i + 0.5) * zs.length) / k)]);
  const assign = new Array(items.length).fill(0);
  for (let iter = 0; iter < 24; iter++) {
    let changed = false;
    for (let i = 0; i < items.length; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = Math.abs(items[i].cz - centers[c]);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        changed = true;
      }
    }
    for (let c = 0; c < k; c++) {
      let sum = 0;
      let n = 0;
      for (let i = 0; i < items.length; i++) {
        if (assign[i] === c) {
          sum += items[i].cz;
          n++;
        }
      }
      if (n) centers[c] = sum / n;
    }
    if (!changed) break;
  }
  const out = [];
  for (let c = 0; c < k; c++) {
    const sub = items.filter((_, i) => assign[i] === c);
    if (sub.length) out.push({ q, items: sub });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Step: wheel extraction — build wheel_* pivot nodes in normalized space
// ---------------------------------------------------------------------------
function extractWheels(doc, cfg, report) {
  const pivotNames = new Set();
  const scene = doc.getRoot().listScenes()[0];
  const b = getBounds(scene);
  const halfW = (b.max[0] - b.min[0]) / 2;
  const H = b.max[1] - b.min[1];
  const L = b.max[2] - b.min[2];
  const gates = {
    x: 0.3 * halfW,
    y: 0.5 * H,
    z: 0.1 * L,
  };
  report.gates = { x: +gates.x.toFixed(3), y: +gates.y.toFixed(3), z: +gates.z.toFixed(3) };

  // Collect matched prims (prim-level, with owning node + matrix).
  const matched = [];
  let totalMatchedTris = 0;
  for (const node of scene.listChildren()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const matName = prim.getMaterial()?.getName() || '';
      const hit =
        testAny(cfg.wheelNode, node.getName(), mesh.getName(), prim.getName()) ||
        testAny(cfg.wheelMat, matName, prim.getName());
      if (!hit) continue;
      if (testAny(cfg.wheelExclude, node.getName(), mesh.getName(), prim.getName(), matName)) continue;
      const pos = prim.getAttribute('POSITION');
      if (!pos) continue;
      totalMatchedTris += (prim.getIndices()?.getCount() ?? pos.getCount()) / 3;
      matched.push({ node, prim, matrix: node.getMatrix() });
    }
  }
  report.matchedWheelTris = Math.round(totalMatchedTris);
  if (!matched.length) {
    report.warnings.push('no wheel prims matched');
    return pivotNames;
  }

  // Per matched prim: read world positions, bucket triangles by quadrant.
  // quadrant keys: fl (x<0,z>0) fr (x>0,z>0) rl (x<0,z<0) rr (x>0,z<0)
  const buckets = { fl: [], fr: [], rl: [], rr: [] }; // {prim, tri:[i,j,k], centroid}
  const stay = new Map(); // prim -> triangle list that failed gates

  for (const entry of matched) {
    const { prim, matrix } = entry;
    const posAcc = prim.getAttribute('POSITION');
    const count = posAcc.getCount();
    const idx = prim.getIndices();
    const triCount = (idx ? idx.getCount() : count) / 3;
    const world = new Float32Array(count * 3);
    const out = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      posAcc.getElement(i, out);
      const w = apply(matrix, out[0], out[1], out[2]);
      world[i * 3] = w[0];
      world[i * 3 + 1] = w[1];
      world[i * 3 + 2] = w[2];
    }
    entry.world = world;
    entry.stayTris = [];
    const idxArr = idx ? idx.getArray() : null;
    for (let t = 0; t < triCount; t++) {
      const i0 = idxArr ? idxArr[t * 3] : t * 3;
      const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
      const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
      const cx = (world[i0 * 3] + world[i1 * 3] + world[i2 * 3]) / 3;
      const cy = (world[i0 * 3 + 1] + world[i1 * 3 + 1] + world[i2 * 3 + 1]) / 3;
      const cz = (world[i0 * 3 + 2] + world[i1 * 3 + 2] + world[i2 * 3 + 2]) / 3;
      if (Math.abs(cx) < gates.x || cy > gates.y || Math.abs(cz) < gates.z) {
        entry.stayTris.push(i0, i1, i2);
        continue;
      }
      const q = (cz >= 0 ? 'f' : 'r') + (cx >= 0 ? 'r' : 'l'); // → fl/fr/rl/rr
      buckets[q].push({ entry, tri: [i0, i1, i2], cx, cy, cz });
    }
  }

  // Cluster each quadrant along Z (handles multi-axle buses).
  const clusterGap = 0.45;
  const minClusterTris = 60;
  const clusters = []; // {q, tris:[...], center:[x,y,z], discarded}
  for (const q of ['fl', 'fr', 'rl', 'rr']) {
    const list = buckets[q].slice().sort((a, b2) => a.cz - b2.cz);
    let cur = [];
    for (const item of list) {
      if (cur.length && item.cz - cur[cur.length - 1].cz > clusterGap) {
        clusters.push({ q, items: cur });
        cur = [];
      }
      cur.push(item);
    }
    if (cur.length) clusters.push({ q, items: cur });
  }

  // Forced splits: twin rear axles whose tyres nearly touch have no z gap,
  // so 1-D k-means cuts the band into per-axle clusters.
  const splitCounts = cfg.splitQuadrants || {};
  for (const [q, k] of Object.entries(splitCounts)) {
    if (k < 2) continue;
    const inQ = clusters.filter((c) => c.q === q);
    if (inQ.length !== 1) continue;
    const cl = inQ[0];
    if (cl.items.length < k * 60) continue;
    const idx = clusters.indexOf(cl);
    clusters.splice(idx, 1, ...kMeansZ(cl.items, k, q));
  }

  for (const cl of clusters) {
    let minx = Infinity, miny = Infinity, minz = Infinity;
    let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
    for (const it of cl.items) {
      for (const vi of it.tri) {
        const w = it.entry.world;
        minx = Math.min(minx, w[vi * 3]); maxx = Math.max(maxx, w[vi * 3]);
        miny = Math.min(miny, w[vi * 3 + 1]); maxy = Math.max(maxy, w[vi * 3 + 1]);
        minz = Math.min(minz, w[vi * 3 + 2]); maxz = Math.max(maxz, w[vi * 3 + 2]);
      }
    }
    cl.center = [(minx + maxx) / 2, (miny + maxy) / 2, (minz + maxz) / 2];
    cl.tris = cl.items.length;
    cl.spanZ = maxz - minz;
    cl.discarded =
      Math.abs(cl.center[0]) < gates.x || cl.center[1] > gates.y || cl.tris < minClusterTris;
  }

  // Discarded clusters (spares, body bits that matched) go back on the body.
  for (const cl of clusters) {
    if (!cl.discarded) continue;
    for (const it of cl.items) it.entry.stayTris.push(it.tri[0], it.tri[1], it.tri[2]);
  }

  const kept = clusters.filter((c) => !c.discarded);
  report.wheelClusters = clusters.map((c) => ({
    q: c.q,
    tris: c.tris,
    center: c.center.map((v) => +v.toFixed(3)),
    spanZ: +c.spanZ.toFixed(3),
    discarded: c.discarded,
  }));

  if (kept.length < 4) {
    report.warnings.push(`only ${kept.length} wheel clusters kept (need 4)`);
  }

  // Name pivots: first cluster per quadrant (highest Z) is the base name.
  const byQ = { fl: [], fr: [], rl: [], rr: [] };
  for (const cl of kept) byQ[cl.q].push(cl);
  for (const q of Object.keys(byQ)) byQ[q].sort((a, b2) => b2.center[2] - a.center[2]);

  const doc2 = doc;
  let created = 0;
  const suffixOf = (q, i) => {
    // i=0 → wheel_fl / wheel_rl ; i>0 → wheel_rl2 etc.
    const base = `wheel_${q}`;
    return i === 0 ? base : `${base}${i + 1}`;
  };

  for (const q of ['fl', 'fr', 'rl', 'rr']) {
    const list = byQ[q];
    for (let i = 0; i < list.length; i++) {
      const cl = list[i];
      const name = suffixOf(q, i);
      const pivot = doc2.createNode(name).setTranslation(cl.center);
      const mesh = doc2.createMesh(name);

      // Group this cluster's triangles by source prim.
      const byPrim = new Map();
      for (const it of cl.items) {
        let arr = byPrim.get(it.entry);
        if (!arr) byPrim.set(it.entry, (arr = []));
        arr.push(it.tri);
      }

      for (const [entry, tris] of byPrim) {
        const newPrim = buildWheelPrim(doc2, entry, tris, cl.center);
        if (newPrim) mesh.addPrimitive(newPrim);
      }
      if (mesh.listPrimitives().length === 0) {
        mesh.dispose();
        pivot.dispose();
        continue;
      }
      pivot.setMesh(mesh);
      scene.addChild(pivot);
      pivotNames.add(name);
      created++;
    }
  }
  report.pivotsCreated = created;

  // Rebuild or dispose the source prims (keep "stay" triangles on the body).
  for (const entry of matched) {
    const { prim, stayTris } = entry;
    if (!stayTris.length) {
      prim.dispose();
      continue;
    }
    rebuildPrimInPlace(doc, prim, stayTris);
  }
  // Drop now-empty mesh nodes.
  for (const node of scene.listChildren()) {
    const mesh = node.getMesh();
    if (mesh && mesh.listPrimitives().length === 0) {
      mesh.dispose();
      node.dispose();
    }
  }
  return pivotNames;
}

/** Build a wheel primitive: positions rebased to the hub centre, rotated. */
function buildWheelPrim(doc, entry, tris, center) {
  const { prim, matrix, world } = entry;
  const srcPos = prim.getAttribute('POSITION');
  const srcSemantics = prim.listSemantics();
  const srcAccs = srcSemantics.map((s) => prim.getAttribute(s));

  // rotation part of the node matrix (for normals/tangents)
  const rot = [matrix[0], matrix[1], matrix[2], matrix[4], matrix[5], matrix[6], matrix[8], matrix[9], matrix[10]];
  const rotate = (x, y, z) => {
    const nx = rot[0] * x + rot[3] * y + rot[6] * z;
    const ny = rot[1] * x + rot[4] * y + rot[7] * z;
    const nz = rot[2] * x + rot[5] * y + rot[8] * z;
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  };

  // remap source vertex index → new index, in triangle order
  const map = new Map();
  const order = [];
  const indices = [];
  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) {
      let n = map.get(v);
      if (n === undefined) {
        n = order.length;
        map.set(v, n);
        order.push(v);
      }
      indices.push(n);
    }
  }

  const newPrim = doc.createPrimitive();
  newPrim.setMode(prim.getMode());
  const mat = prim.getMaterial();
  if (mat) newPrim.setMaterial(mat);

  const out = [0, 0, 0];
  for (let si = 0; si < srcSemantics.length; si++) {
    const semantic = srcSemantics[si];
    const src = srcAccs[si];
    if (!src) continue;
    const type = src.getType();
    const comps = type === 'SCALAR' ? 1 : type === 'VEC2' ? 2 : type === 'VEC3' ? 3 : type === 'VEC4' ? 4 : 4;
    const Ctor = src.getArray()?.constructor ?? Float32Array;
    const arr = new Ctor(order.length * comps);
    const useWorld = semantic === 'POSITION';
    const useRot = semantic === 'NORMAL' || semantic === 'TANGENT';
    for (let i = 0; i < order.length; i++) {
      const sv = order[i];
      if (useWorld) {
        const x = world[sv * 3] - center[0];
        const y = world[sv * 3 + 1] - center[1];
        const z = world[sv * 3 + 2] - center[2];
        arr[i * comps] = x;
        arr[i * comps + 1] = y;
        arr[i * comps + 2] = z;
      } else if (useRot) {
        src.getElement(sv, out);
        const r = rotate(out[0], out[1], out[2]);
        arr[i * comps] = r[0];
        arr[i * comps + 1] = r[1];
        arr[i * comps + 2] = r[2];
        if (comps === 4) arr[i * comps + 3] = out[3];
      } else {
        src.getElement(sv, out);
        for (let k = 0; k < comps; k++) arr[i * comps + k] = out[k];
      }
    }
    const acc = doc.createAccessor().setType(type).setArray(arr);
    if (src.getNormalized()) acc.setNormalized(true);
    newPrim.setAttribute(semantic, acc);
  }

  const idxArr = order.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  newPrim.setIndices(doc.createAccessor().setType('SCALAR').setArray(idxArr));
  return newPrim;
}

/** Keep only the listed triangles of an existing primitive (body remainder). */
function rebuildPrimInPlace(doc, prim, triIndices) {
  const srcPos = prim.getAttribute('POSITION');
  const semantics = prim.listSemantics();
  const accs = semantics.map((s) => prim.getAttribute(s));
  const map = new Map();
  const order = [];
  const indices = [];
  for (let t = 0; t < triIndices.length; t += 3) {
    for (const v of [triIndices[t], triIndices[t + 1], triIndices[t + 2]]) {
      let n = map.get(v);
      if (n === undefined) {
        n = order.length;
        map.set(v, n);
        order.push(v);
      }
      indices.push(n);
    }
  }
  const out = [0, 0, 0];
  for (let si = 0; si < semantics.length; si++) {
    const src = accs[si];
    if (!src) continue;
    const type = src.getType();
    const comps = type === 'SCALAR' ? 1 : type === 'VEC2' ? 2 : type === 'VEC3' ? 3 : 4;
    const Ctor = src.getArray()?.constructor ?? Float32Array;
    const arr = new Ctor(order.length * comps);
    for (let i = 0; i < order.length; i++) {
      src.getElement(order[i], out);
      for (let k = 0; k < comps; k++) arr[i * comps + k] = out[k];
    }
    const acc = doc.createAccessor().setType(type).setArray(arr);
    if (src.getNormalized()) acc.setNormalized(true);
    prim.setAttribute(semantics[si], acc);
  }
  const idxArr = order.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(idxArr));
}

// ---------------------------------------------------------------------------
// Step: doors — front doors under door_l / door_r hinge pivots
// ---------------------------------------------------------------------------
function extractDoors(doc, cfg, report, pivotNames) {
  if (!cfg.doorMatch) return;
  const scene = doc.getRoot().listScenes()[0];

  // Matched prims grouped by owning node.
  const byNode = new Map();
  for (const node of scene.listChildren()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const matName = prim.getMaterial()?.getName() || '';
      const hit = testAny(cfg.doorMatch, node.getName(), mesh.getName(), prim.getName(), matName);
      if (!hit) continue;
      if (!byNode.has(node)) byNode.set(node, []);
      byNode.get(node).push(prim);
    }
  }
  if (!byNode.size) {
    report.warnings.push('doorMatch matched nothing');
    return;
  }

  // Split nodes that hold both door and non-door prims.
  const doorNodes = [];
  for (const [node, prims] of byNode) {
    const mesh = node.getMesh();
    if (prims.length === mesh.listPrimitives().length) {
      doorNodes.push({ node, prims });
      continue;
    }
    // Extract matched prims into a dedicated node with the same matrix.
    const newMesh = doc.createMesh(`${node.getName()}_doorpart`);
    for (const p of prims) {
      mesh.removePrimitive(p);
      newMesh.addPrimitive(p);
    }
    const n = doc.createNode(`${node.getName()}_doorpart`).setMatrix(node.getMatrix());
    n.setMesh(newMesh);
    scene.addChild(n);
    doorNodes.push({ node: n, prims: newMesh.listPrimitives() });
  }

  // Side split by world X.
  const sides = { l: [], r: [] };
  for (const entry of doorNodes) {
    const b = nodeBounds(entry.node);
    const cx = (b.min[0] + b.max[0]) / 2;
    (cx >= 0 ? sides.r : sides.l).push({ ...entry, bounds: b, cx });
  }

  const made = [];
  for (const side of ['l', 'r']) {
    const list = sides[side];
    if (!list.length) continue;
    let minx = Infinity, miny = Infinity, minz = Infinity;
    let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
    for (const d of list) {
      minx = Math.min(minx, d.bounds.min[0]); maxx = Math.max(maxx, d.bounds.max[0]);
      miny = Math.min(miny, d.bounds.min[1]); maxy = Math.max(maxy, d.bounds.max[1]);
      minz = Math.min(minz, d.bounds.min[2]); maxz = Math.max(maxz, d.bounds.max[2]);
    }
    // Hinge on the door's front edge (front-hinged panels).
    const pivotPos = [(minx + maxx) / 2, (miny + maxy) / 2, maxz - 0.04];
    const pivot = doc.createNode(`door_${side}`).setTranslation(pivotPos);
    for (const d of list) {
      const m = d.node.getMatrix();
      const rebased = mul(translateM(-pivotPos[0], -pivotPos[1], -pivotPos[2]), m);
      d.node.setMatrix(rebased);
      pivot.addChild(d.node);
    }
    scene.addChild(pivot);
    pivotNames.add(`door_${side}`);
    made.push({ side, doors: list.length, pivot: pivotPos.map((v) => +v.toFixed(3)) });
  }
  report.doors = made;
}

function nodeBounds(node) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const m = node.getWorldMatrix ? node.getWorldMatrix() : node.getMatrix();
  const mesh = node.getMesh();
  if (!mesh) return { min: [0, 0, 0], max: [0, 0, 0] };
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const a = pos.getMin([Infinity, Infinity, Infinity]);
    const b = pos.getMax([-Infinity, -Infinity, -Infinity]);
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? b[0] : a[0];
      const y = i & 2 ? b[1] : a[1];
      const z = i & 4 ? b[2] : a[2];
      const w = apply(m, x, y, z);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], w[k]);
        max[k] = Math.max(max[k], w[k]);
      }
    }
  }
  return { min, max };
}

// ---------------------------------------------------------------------------
// Step: seat anchor detection
// ---------------------------------------------------------------------------
function detectSeat(doc, cfg, report) {
  if (cfg.seat) {
    report.seat = cfg.seat;
    return cfg.seat;
  }
  const scene = doc.getRoot().listScenes()[0];
  const b = getBounds(scene);
  const halfW = (b.max[0] - b.min[0]) / 2;
  const L = b.max[2] - b.min[2];
  const re = cfg.seatMatch ?? /seat|cushion/i;
  let best = null;
  let bestScore = -Infinity;
  for (const node of scene.listChildren()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      const lab = label(node, prim);
      if (!re.test(lab)) continue;
      const nb = nodeBounds(node);
      const size = [nb.max[0] - nb.min[0], nb.max[1] - nb.min[1], nb.max[2] - nb.min[2]];
      const c = [(nb.min[0] + nb.max[0]) / 2, (nb.min[1] + nb.max[1]) / 2, (nb.min[2] + nb.max[2]) / 2];
      // Prefer compact, right-hand-drive (x>0), front-half seats.
      let score = 0;
      if (size[0] < halfW) score += 2; // not a full-width bench
      if (c[0] > 0.1 * halfW) score += 3; // driver's side (India RHD)
      if (c[2] > 0) score += 2; // front half
      if (size[2] < 0.35 * L) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  if (!best) {
    report.warnings.push('seat detection failed — using origin fallback');
    best = [0, 0.6, 0.2];
  }
  report.seat = best.map((v) => +v.toFixed(3));
  return report.seat;
}

// ---------------------------------------------------------------------------
// KTX2 passes via the gltf-transform CLI (spawns the local ktx binary)
// ---------------------------------------------------------------------------
function runCli(args) {
  const env = { ...process.env, PATH: `${KTX_BIN}${path.delimiter}${process.env.PATH}` };
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) {
    console.error(res.stdout?.toString());
    console.error(res.stderr?.toString());
    throw new Error(`gltf-transform ${args[0]} failed (exit ${res.status})`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function optimize(cfg) {
  const report = { id: cfg.id, warnings: [] };
  const src = path.join(ROOT, cfg.src);
  const stage0 = path.join(TMP_DIR, `${cfg.id}.stage0.glb`);
  const stage1 = path.join(TMP_DIR, `${cfg.id}.stage1.glb`);
  const stage2 = path.join(TMP_DIR, `${cfg.id}.stage2.glb`);
  const out = path.join(OUT_DIR, `${cfg.id}.glb`);
  const t0 = Date.now();

  const doc = await io.read(src);
  const root = doc.getRoot();
  report.inputBytes = fileSize(src);
  report.inputTris = countTris(doc);

  // Door animations would block flatten; the game animates doors itself.
  for (const anim of root.listAnimations()) anim.dispose();

  await doc.transform(flatten());
  normalize(doc, cfg, report);
  const pivots = cfg.skipWheels ? new Set() : extractWheels(doc, cfg, report);
  if (!cfg.skipWheels) extractDoors(doc, cfg, report, pivots);
  detectSeat(doc, cfg, report);

  const before = countTris(doc);
  const ratio = Math.min(1, cfg.targetTris / Math.max(1, before));
  await doc.transform(
    // Wheel/door pivots must stay separate so each hub can spin on its own.
    join({ filter: (node) => !pivots.has(node.getName()) }),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.0015 }),
    dedup(),
    prune({ keepAttributes: true, keepIndices: true, keepLeaves: false }),
  );
  report.outputTris = countTris(doc);
  report.outputPrims = countPrims(doc);

  mkdirSync(TMP_DIR, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });
  await io.write(stage0, doc);

  // GPU textures: UASTC (near-lossless) for normal/ORM, ETC1S q255 for the rest.
  runCli([
    'uastc',
    stage0,
    stage1,
    '--slots',
    '{normalTexture,occlusionTexture,metallicRoughnessTexture}',
    '--resize',
    '4096',
  ]);
  runCli(['etc1s', stage1, stage2, '--resize', '4096', '--quality', '255']);

  // The CLI rewrites drop geometry compression — re-apply meshopt last.
  const packed = await io.read(stage2);
  await packed.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(out, packed);

  report.outputBytes = fileSize(out);
  report.seconds = ((Date.now() - t0) / 1000).toFixed(1);
  return report;
}

function printReport(r) {
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  console.log('='.repeat(72));
  console.log(
    `${r.id}: ${mb(r.inputBytes)} → ${mb(r.outputBytes)}  |  tris ${r.inputTris} → ${r.outputTris}  |  prims ${r.outputPrims}  |  ${r.seconds}s`,
  );
  if (r.normalized) console.log(`  normalized: size ${r.normalized.size.join(' x ')}, scale ${r.normalized.scale}`);
  if (r.gates) console.log(`  gates: |x|≥${r.gates.x}  y≤${r.gates.y}  |z|≥${r.gates.z}`);
  if (r.matchedWheelTris !== undefined) console.log(`  matched wheel tris: ${r.matchedWheelTris}`);
  if (r.wheelClusters) {
    console.log(`  wheel clusters (${r.wheelClusters.length}):`);
    for (const c of r.wheelClusters) {
      console.log(
        `    ${c.q} ${c.discarded ? 'DISCARD' : 'keep   '} tris=${String(c.tris).padStart(6)} center=(${c.center.join(', ')}) spanZ=${c.spanZ}`,
      );
    }
  }
  if (r.pivotsCreated !== undefined) console.log(`  pivots created: ${r.pivotsCreated}`);
  if (r.doors) console.log(`  doors: ${JSON.stringify(r.doors)}`);
  if (r.seat) console.log(`  seat: [${r.seat.join(', ')}]`);
  for (const w of r.warnings) console.log(`  WARNING: ${w}`);
}

async function main() {
  await MeshoptEncoder.ready;
  const wanted = process.argv.slice(2);
  const list = wanted.length ? MODELS.filter((m) => wanted.includes(m.id)) : MODELS;
  if (!list.length) {
    console.error(`no matching model ids; known: ${MODELS.map((m) => m.id).join(', ')}`);
    process.exit(1);
  }
  const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};
  const reports = [];
  for (const cfg of list) {
    try {
      const r = await optimize(cfg);
      printReport(r);
      reports.push(r);
      manifest[cfg.id] = {
        file: `${cfg.id}.glb`,
        seat: r.seat ?? cfg.seat ?? [0, 0.6, 0.2],
        tris: r.outputTris,
        prims: r.outputPrims,
        bytes: r.outputBytes,
      };
    } catch (err) {
      console.error(`FAILED ${cfg.id}:`, err.stack || err.message);
      process.exitCode = 1;
    }
  }
  if (reports.length) {
    mkdirSync(path.dirname(MANIFEST), { recursive: true });
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log('='.repeat(72));
    console.log(`manifest → ${path.relative(ROOT, MANIFEST)} (${Object.keys(manifest).length} entries)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
