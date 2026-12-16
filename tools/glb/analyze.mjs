// Offline model analysis: world-space mesh listing + wheel/texture budget report.
// Usage: node tools/glb/analyze.mjs <file.glb> [--wheels] [--meshes]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

function bboxOfPrimitive(doc, prim) {
  const pos = prim.getAttribute('POSITION');
  if (!pos) return null;
  const min = pos.getMin([Infinity, Infinity, Infinity]);
  const max = pos.getMax([-Infinity, -Infinity, -Infinity]);
  return { min, max };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith('--'));
  const showWheels = args.includes('--wheels');
  const showMeshes = args.includes('--meshes');

  for (const file of files) {
    const doc = await io.read(file);
    const root = doc.getRoot();
    console.log('='.repeat(72));
    console.log(file.split(/[\\/]/).pop());

    // texture budget
    let texBytes = 0, texCount = 0, maxDim = 0;
    const dims = {};
    for (const tex of root.listTextures()) {
      texCount++;
      const img = tex.getImage();
      const size = img ? img.byteLength : 0;
      texBytes += size;
      const w = tex.getSize?.()[0] ?? 0;
      const h = tex.getSize?.()[1] ?? 0;
      const d = Math.max(w, h);
      maxDim = Math.max(maxDim, d);
      const key = `${d}px`;
      dims[key] = (dims[key] || 0) + 1;
    }
    console.log(`textures: ${texCount}, raw ${(texBytes / 1048576).toFixed(1)} MB, max ${maxDim}px, by size: ${JSON.stringify(dims)}`);
    console.log(`materials: ${root.listMaterials().length}, meshes: ${root.listMeshes().length}, nodes: ${root.listNodes().length}`);

    // world-space mesh boxes via node hierarchy
    const results = [];
    const walk = (node, matrix) => {
      const m = node.getWorldMatrix();
      // node.getWorldMatrix is world matrix already
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const box = bboxOfPrimitive(doc, prim);
        if (!box) continue;
        // transform 8 corners
        const corners = [];
        for (let i = 0; i < 8; i++) {
          const x = i & 1 ? box.max[0] : box.min[0];
          const y = i & 2 ? box.max[1] : box.min[1];
          const z = i & 4 ? box.max[2] : box.min[2];
          corners.push([
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14],
          ]);
        }
        const wmin = [Infinity, Infinity, Infinity], wmax = [-Infinity, -Infinity, -Infinity];
        for (const c of corners) {
          for (let k = 0; k < 3; k++) {
            wmin[k] = Math.min(wmin[k], c[k]);
            wmax[k] = Math.max(wmax[k], c[k]);
          }
        }
        const center = [(wmin[0] + wmax[0]) / 2, (wmin[1] + wmax[1]) / 2, (wmin[2] + wmax[2]) / 2];
        const size = [wmax[0] - wmin[0], wmax[1] - wmin[1], wmax[2] - wmin[2]];
        const tris = prim.getIndices() ? prim.getIndices().getCount() / 3 : prim.getAttribute('POSITION').getCount() / 3;
        results.push({
          nodeName: node.getName(),
          meshName: prim.getName() || node.getMesh().getName(),
          matName: prim.getMaterial()?.getName() || '',
          center, size, wmin, wmax, tris,
        });
      }
      for (const child of node.listChildren()) walk(child, matrix);
    };
    for (const scene of root.listScenes()) {
      for (const node of scene.listChildren()) walk(node, null);
    }

    // overall bounds
    const gmin = [Infinity, Infinity, Infinity], gmax = [-Infinity, -Infinity, -Infinity];
    for (const r of results) {
      for (let k = 0; k < 3; k++) {
        gmin[k] = Math.min(gmin[k], r.wmin[k]);
        gmax[k] = Math.max(gmax[k], r.wmax[k]);
      }
    }
    const gsize = gmax.map((v, i) => v - gmin[i]);
    console.log(`bounds: size ${gsize.map((v) => v.toFixed(2)).join(' x ')}  min ${gmin.map((v) => v.toFixed(2)).join(',')}  max ${gmax.map((v) => v.toFixed(2)).join(',')}`);

    const totalTris = results.reduce((s, r) => s + r.tris, 0);
    console.log(`prims listed: ${results.length}, tris: ${Math.round(totalTris)}`);

    // wheel candidates: center in lower 40% of height, away from centerline OR name match
    const yLow = gmin[1] + gsize[1] * 0.42;
    const nameHit = (r) => /wheel|tyre|tire|rim|alloy|hub/i.test(`${r.nodeName} ${r.meshName}`);
    const geoHit = (r) => r.center[1] < yLow && Math.abs(r.center[0]) > gsize[0] * 0.22 && r.size[1] < gsize[1] * 0.5;
    const wheels = results.filter((r) => nameHit(r) || geoHit(r));
    if (showWheels || true) {
      console.log(`wheel candidates: ${wheels.length} (tris ${Math.round(wheels.reduce((s, r) => s + r.tris, 0))})`);
      // cluster by quadrant
      const quads = { FL: [], FR: [], RL: [], RR: [], other: [] };
      for (const r of wheels) {
        const front = r.center[2] > (gmin[2] + gsize[2] / 2);
        const left = r.center[0] > 0; // model space, unknown handedness
        const key = front ? (left ? 'FL' : 'FR') : (left ? 'RL' : 'RR');
        // only if actually near a side
        if (Math.abs(r.center[0]) < gsize[0] * 0.18) quads.other.push(r);
        else quads[key].push(r);
      }
      for (const [k, list] of Object.entries(quads)) {
        if (!list.length) continue;
        const names = [...new Set(list.map((r) => r.nodeName || r.meshName))].slice(0, 6);
        const c = list.reduce((s, r) => s.map((v, i) => v + r.center[i] / list.length), [0, 0, 0]);
        console.log(`  ${k}: ${list.length} prims, ${Math.round(list.reduce((s, r) => s + r.tris, 0))} tris, center (${c.map((v) => v.toFixed(2)).join(',')}), e.g. ${names.join(' | ')}`);
      }
    }

    if (showMeshes) {
      results.sort((a, b) => b.tris - a.tris);
      for (const r of results.slice(0, 40)) {
        console.log(`  ${String(Math.round(r.tris)).padStart(7)} tris  c(${r.center.map((v) => v.toFixed(1)).join(',')})  sz(${r.size.map((v) => v.toFixed(1)).join(',')})  node="${r.nodeName}" mesh="${r.meshName}" mat="${r.matName}"`);
      }
    }

    // material merge potential (static, excluding wheel candidates)
    const wheelSet = new Set(wheels.map((r) => `${r.nodeName}|${r.meshName}`));
    const byMat = new Map();
    for (const r of results) {
      if (wheelSet.has(`${r.nodeName}|${r.meshName}`)) continue;
      const key = r.matName || '(none)';
      const e = byMat.get(key) || { prims: 0, tris: 0 };
      e.prims++; e.tris += r.tris;
      byMat.set(key, e);
    }
    const sorted = [...byMat.entries()].sort((a, b) => b[1].tris - a[1].tris);
    console.log(`static merge groups (by material): ${sorted.length}; top: ${sorted.slice(0, 8).map(([k, v]) => `${k}:${v.prims}p/${Math.round(v.tris)}t`).join(', ')}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
