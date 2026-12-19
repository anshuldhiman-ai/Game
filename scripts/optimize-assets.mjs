import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_DIR = path.join(ROOT, 'public', 'models', 'cars');
const BACKUP_DIR = path.join(ROOT, '.tmp-ext', 'asset-backups', 'cars');
const TEMP_DIR = path.join(ROOT, '.tmp-ext', 'optimize-assets');
const KTX_BIN = path.join(ROOT, '.tmp-ext', 'ktxsw', 'bin');
const GLTF_TRANSFORM_CLI = path.join(ROOT, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js');
const TARGET_TRIANGLES = 45_000;
const MODEL_IDS = ['alphard', 'scorpio', 'scania', 'fortuner', 'bulldozer'];
const DRY_RUN = process.argv.includes('--dry-run');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
  'meshopt.encoder': MeshoptEncoder,
});

function triangleCount(document) {
  let total = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const indices = primitive.getIndices();
      const positions = primitive.getAttribute('POSITION');
      total += Math.floor((indices?.getCount() ?? positions?.getCount() ?? 0) / 3);
    }
  }
  return total;
}

function runGltfTransform(args) {
  const env = {
    ...process.env,
    PATH: `${KTX_BIN}${path.delimiter}${process.env.PATH ?? ''}`,
  };
  const result = spawnSync(process.execPath, [GLTF_TRANSFORM_CLI, ...args], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`gltf-transform ${args[0]} failed (${result.status})`);
}

async function optimize(id) {
  const file = path.join(MODEL_DIR, `${id}.glb`);
  if (!existsSync(file)) throw new Error(`Missing vehicle GLB: ${file}`);

  mkdirSync(BACKUP_DIR, { recursive: true });
  mkdirSync(TEMP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `${id}.glb`);
  if (!existsSync(backup)) copyFileSync(file, backup);

  const simplifiedPath = path.join(TEMP_DIR, `${id}.simplified.glb`);
  const uastcPath = path.join(TEMP_DIR, `${id}.uastc.glb`);
  const compressedPath = path.join(TEMP_DIR, `${id}.ktx2.glb`);
  const document = await io.read(file);
  const inputTriangles = triangleCount(document);
  const ratio = Math.min(1, (TARGET_TRIANGLES * 0.96) / Math.max(1, inputTriangles));
  await document.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.02, lockBorder: false }),
    dedup(),
    prune({ keepAttributes: true, keepIndices: true, keepLeaves: false }),
  );

  let outputTriangles = triangleCount(document);
  if (outputTriangles > TARGET_TRIANGLES) {
    await document.transform(
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: (TARGET_TRIANGLES * 0.96) / outputTriangles,
        error: 0.08,
        lockBorder: false,
      }),
    );
    outputTriangles = triangleCount(document);
  }
  if (outputTriangles > TARGET_TRIANGLES) {
    console.warn(`  [warn] ${id}: best simplification reached ${outputTriangles.toLocaleString()} tris (continuing with KTX2 texture compression)`);
  }

  await document.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(simplifiedPath, document);
  runGltfTransform([
    'uastc',
    simplifiedPath,
    uastcPath,
    '--slots',
    '{normalTexture,occlusionTexture,metallicRoughnessTexture}',
    '--resize',
    '1024',
  ]);
  runGltfTransform(['etc1s', uastcPath, compressedPath, '--resize', '1024', '--quality', '255']);

  const packed = await io.read(compressedPath);
  await packed.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(file, packed);
  console.log(
    `${id}: ${inputTriangles.toLocaleString()} -> ${outputTriangles.toLocaleString()} triangles, ` +
      `${(statSync(file).size / 1_048_576).toFixed(1)} MiB (backup: .tmp-ext/asset-backups/cars/${id}.glb)`,
  );
}

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
for (const id of MODEL_IDS) {
  if (DRY_RUN) {
    const file = path.join(MODEL_DIR, `${id}.glb`);
    const document = await io.read(file);
    console.log(`${id}: ${triangleCount(document).toLocaleString()} source triangles`);
    continue;
  }
  await optimize(id);
}
