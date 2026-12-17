import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  buildCabinSide,
  makeDoor,
  makeHornOkPleaseTexture,
  makeInterior,
  makeLamp,
  makePaint,
  makePlateTexture,
  makeSeat,
  makeSteeringWheel,
  makeWheel,
  roundedBox,
  VEHICLE_MATERIALS,
  type DoorBuild,
} from '../VehicleParts';
import { VEHICLE_SIZE_K, type VehicleSpec } from '../../physics/VehiclePhysics';
import carsManifest from './cars.manifest.json';

// ---------------------------------------------------------------------------
// Shared GLB loader (Draco + Meshopt + KTX2/Basis) for the real car models
// ---------------------------------------------------------------------------
let sharedGltfLoader: GLTFLoader | null = null;

/**
 * Wire the GPU-aware loaders once, after the renderer exists (KTX2 needs it
 * to pick the right texture transcode path). Called from GameApp.
 */
export function configureVehicleLoaders(renderer: THREE.WebGLRenderer): void {
  if (sharedGltfLoader) return;
  const draco = new DRACOLoader();
  draco.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
  const ktx2 = new KTX2Loader()
    .setTranscoderPath(`${import.meta.env.BASE_URL}basis/`)
    .detectSupport(renderer);
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.setKTX2Loader(ktx2);
  sharedGltfLoader = loader;
}

function getGltfLoader(): GLTFLoader {
  if (!sharedGltfLoader) {
    console.warn('[vehicles] configureVehicleLoaders() was not called — car textures may not decode');
    const draco = new DRACOLoader();
    draco.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
    sharedGltfLoader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedGltfLoader;
}

export interface GlbCarEntry {
  file: string;
  /** Driver seat in normalized car space (metres, +Z forward, +X right). */
  seat: number[];
  tris?: number;
  prims?: number;
  bytes?: number;
}

const glbCarCache = new Map<string, Promise<THREE.Group | null>>();
const preloadedAssetBuffers = new Map<string, ArrayBuffer>();
let preloadPromise: Promise<void> | null = null;

export function loadGltfWithCache(loader: GLTFLoader, url: string) {
  return enqueueGlbDecode(() => {
    const buf = preloadedAssetBuffers.get(url);
    if (buf) {
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }));
      return loader.loadAsync(blobUrl).finally(() => {
        URL.revokeObjectURL(blobUrl);
        // Free duplicate raw GLB buffer from JS heap after parse (Cache API keeps disk copy)
        preloadedAssetBuffers.delete(url);
      });
    }
    return loader.loadAsync(url);
  });
}

export interface PreloadProgress {
  pct: number;
  etaSec: number | null;
  loadedBytes: number;
  totalBytes: number;
}

const ASSET_CACHE_NAME = 'mini-india-assets-v1';

/**
 * Pre-download all 3D models & files in parallel batches with Cache API
 * persistence and byte-level streaming so progress & ETA stay exact.
 */
export function preloadAllAssets(
  onProgress?: (info: PreloadProgress) => void,
): Promise<void> {
  if (preloadPromise) return preloadPromise;

  const base = import.meta.env.BASE_URL;
  const manifestEntries = Object.entries(carsManifest as Record<string, GlbCarEntry>);
  const items: Array<{ url: string; estBytes: number }> = [
    ...manifestEntries.map(([, entry]) => ({
      url: `${base}models/cars/${entry.file}`,
      estBytes: entry.bytes ?? 8_000_000,
    })),
    { url: '/models/c172.glb', estBytes: 4_500_000 },
    { url: '/models/citation2.glb', estBytes: 6_500_000 },
    { url: '/models/helicopter2.glb', estBytes: 5_000_000 },
    { url: '/models/bell206.glb', estBytes: 5_000_000 },
    { url: '/models/CarConcept.glb', estBytes: 5_500_000 },
    { url: '/models/ram_temple.glb', estBytes: 4_500_000 },
    { url: '/models/toll_plaza.glb', estBytes: 3_500_000 },
    { url: '/models/yas_marina.glb', estBytes: 14_000_000 },
    { url: '/models/c17_globemaster.glb', estBytes: 3_700_000 },
    { url: '/models/low_poly_trees.glb', estBytes: 8_000_000 },
    { url: '/models/peak_house.glb', estBytes: 900_000 },
    { url: '/models/clock_tower.glb', estBytes: 7_000_000 },
    { url: '/character.glb', estBytes: 2_500_000 },
  ];

  preloadPromise = (async () => {
    let totalBytes = items.reduce((sum, it) => sum + it.estBytes, 0);
    let loadedBytes = 0;
    const startTime = performance.now();
    let lastEmit = 0;
    let emaSpeed = 0; // bytes/sec
    let lastSampleTime = startTime;
    let lastSampleBytes = 0;

    const emit = (force = false) => {
      const now = performance.now();
      if (!force && now - lastEmit < 80) return;
      lastEmit = now;

      const dt = (now - lastSampleTime) / 1000;
      if (dt >= 0.25) {
        const instSpeed = (loadedBytes - lastSampleBytes) / dt;
        emaSpeed = emaSpeed > 0 ? emaSpeed * 0.65 + instSpeed * 0.35 : instSpeed;
        lastSampleTime = now;
        lastSampleBytes = loadedBytes;
      }

      const pct = totalBytes > 0 ? Math.min(100, (loadedBytes / totalBytes) * 100) : 0;
      const remaining = Math.max(0, totalBytes - loadedBytes);
      let etaSec: number | null = null;
      if (emaSpeed > 50_000 && remaining > 0) {
        etaSec = Math.ceil(remaining / emaSpeed);
      } else if (now - startTime > 1500 && loadedBytes > 0 && remaining > 0) {
        const avgSpeed = loadedBytes / ((now - startTime) / 1000);
        if (avgSpeed > 10_000) etaSec = Math.ceil(remaining / avgSpeed);
      }
      onProgress?.({ pct, etaSec, loadedBytes, totalBytes });
    };

    emit(true);

    let cache: Cache | null = null;
    try {
      if ('caches' in window) {
        cache = await caches.open(ASSET_CACHE_NAME);
      }
    } catch {
      cache = null;
    }

    const batchSize = 6;
    for (let i = 0; i < items.length; i += batchSize) {
      const batch = items.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (item) => {
          try {
            if (preloadedAssetBuffers.has(item.url)) {
              const len = preloadedAssetBuffers.get(item.url)!.byteLength;
              totalBytes += len - item.estBytes;
              loadedBytes += len;
              emit();
              return;
            }

            // 1. Fast path: local Cache API (near-instant on repeat visits)
            if (cache) {
              const cached = await cache.match(item.url);
              if (cached) {
                const buf = await cached.arrayBuffer();
                preloadedAssetBuffers.set(item.url, buf);
                totalBytes += buf.byteLength - item.estBytes;
                loadedBytes += buf.byteLength;
                emit();
                return;
              }
            }

            // 2. Network path with byte-level streaming for exact progress & ETA
            const res = await fetch(item.url);
            if (!res.ok) return;

            const cl = Number(res.headers.get('content-length') || 0);
            if (cl > 0) {
              totalBytes += cl - item.estBytes;
            }

            if (res.body) {
              const reader = res.body.getReader();
              const chunks: Uint8Array[] = [];
              let fileBytes = 0;
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                  chunks.push(value);
                  fileBytes += value.byteLength;
                  loadedBytes += value.byteLength;
                  emit();
                }
              }
              const merged = new Uint8Array(fileBytes);
              let offset = 0;
              for (const c of chunks) {
                merged.set(c, offset);
                offset += c.byteLength;
              }
              const buf = merged.buffer;
              if (cl <= 0) {
                totalBytes += fileBytes - item.estBytes;
              }
              preloadedAssetBuffers.set(item.url, buf);
              if (cache) {
                void cache.put(
                  item.url,
                  new Response(buf, {
                    headers: { 'Content-Type': 'model/gltf-binary' },
                  }),
                ).catch(() => {});
              }
            } else {
              const buf = await res.arrayBuffer();
              totalBytes += buf.byteLength - item.estBytes;
              loadedBytes += buf.byteLength;
              preloadedAssetBuffers.set(item.url, buf);
            }
            emit();
          } catch {
            // Non-fatal: loader will retry on demand if offline/transient
            loadedBytes += item.estBytes;
            emit();
          }
        }),
      );
    }

    onProgress?.({ pct: 100, etaSec: 0, loadedBytes: totalBytes, totalBytes });
  })();

  return preloadPromise;
}

export async function awaitAllVehicleModels(
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  const all = [...glbCarCache.values(), ...glbCache.values()];
  const total = all.length;
  if (total === 0) return;
  let done = 0;
  onProgress?.(0, total);
  await Promise.all(
    all.map((p) =>
      p.finally(() => {
        done++;
        onProgress?.(done, total);
      }),
    ),
  );
}

const decodeQueue: Array<() => void> = [];
let activeDecodes = 0;
const MAX_CONCURRENT_DECODES = 1;

function enqueueGlbDecode<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeDecodes++;
      // Stagger heavy Draco/Meshopt decodes with a 95ms breathing gap so
      // startup never spikes RAM/VRAM or crashes WebGL.
      window.setTimeout(() => {
        task()
          .then(resolve, reject)
          .finally(() => {
            activeDecodes--;
            const next = decodeQueue.shift();
            if (next) next();
          });
      }, 95);
    };
    if (activeDecodes < MAX_CONCURRENT_DECODES) run();
    else decodeQueue.push(run);
  });
}

function loadGlbCar(file: string): Promise<THREE.Group | null> {
  const existing = glbCarCache.get(file);
  if (existing) return existing;
  const p = loadGltfWithCache(getGltfLoader(), `${import.meta.env.BASE_URL}models/cars/${file}`)
    .then((gltf) => {
      const root = gltf.scene;
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const skipShadow = /glass|window|interior|seat|lamp|light|badge|logo/i.test(
          `${mesh.name} ${(mesh.material as THREE.Material | undefined)?.name ?? ''}`,
        );
        // GLB cars carry 95k-590k tris each; a lightweight 12-tri shadow hull
        // casts the ground shadow while GLB meshes keep crisp receiveShadow.
        mesh.castShadow = false;
        mesh.receiveShadow = !skipShadow;
        if (mesh.geometry?.attributes?.tangent) {
          mesh.geometry.deleteAttribute('tangent');
        }
        const mat = mesh.material as THREE.MeshStandardMaterial & {
          clearcoatRoughness?: number;
          transmission?: number;
        };
        if (mat) {
          // KHR_materials_transmission triggers a full extra scene render pass per frame in Three.js;
          // swap to fast alpha glass on windows, and force opaque on bulldozer.glb (lambert1).
          if (file === 'bulldozer.glb') {
            mat.transmission = 0;
            mat.transparent = false;
            mat.opacity = 1;
            mat.depthWrite = true;
          } else if (typeof mat.transmission === 'number' && mat.transmission > 0) {
            mat.transmission = 0;
            mat.transparent = true;
            mat.opacity = Math.min(mat.opacity ?? 1, 0.44);
          }
          if (typeof mat.roughness === 'number') mat.roughness = Math.max(0.08, mat.roughness);
          if (typeof mat.clearcoatRoughness === 'number') {
            mat.clearcoatRoughness = Math.max(0.08, mat.clearcoatRoughness);
          }
          for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.aoMap]) {
            if (tex) tex.anisotropy = 2;
          }
          if (typeof mat.emissiveIntensity === 'number') {
            mat.emissiveIntensity = Math.min(2.5, mat.emissiveIntensity);
          }
          if ('envMapIntensity' in mat) mat.envMapIntensity = 1.0;
        }
      });
      return root;
    })
    .catch((err: unknown) => {
      console.error(`[vehicles] GLB car failed to load (${file}):`, err);
      return null;
    });
  glbCarCache.set(file, p);
  return p;
}

/** Wheel pivot name → index in `spec.wheels` (fourWheels order). */
const WHEEL_SPEC_4: Record<string, number> = {
  wheel_fl: 0,
  wheel_fr: 1,
  wheel_rl: 2,
  wheel_rr: 3,
};
/** Twin-rear-axle coaches (busWheels order: FL, FR, RL1, RL2, RR1, RR2). */
const WHEEL_SPEC_6: Record<string, number> = {
  wheel_fl: 0,
  wheel_fr: 1,
  wheel_rl: 2,
  wheel_rl2: 3,
  wheel_rr: 4,
  wheel_rr2: 5,
};

/** Vehicle ids whose visuals come from optimized GLBs in public/models/cars. */
export const GLB_CAR_IDS = new Set([
  'fortuner',
  'scorpio',
  'defender',
  'alphard',
  'scania',
  'f1-redbull',
  'f1-audi',
  'f1-mercedes',
]);

/** Extra aftermarket accessories & baked shadow quads to strip from Defender. */
const DEFENDER_EXTRA_NODES = new Set([
  'Object_128', // Baked ground shadow quad
  'Object_159', // Roof rack shadow quad
  'Object_31',  // Expedition roof rack bars
  'Object_153', // Roof rack frame
  'Object_155', // Roof rack chrome trim
  'Object_157', // Roof rack normals
  'Object_166', // Front A-frame bullbar (VPLE90AFP01)
  'Object_177', // Raised air intake snorkel (VPLEP0435)
  'Object_149', // Deployable side steps (VPLEP0434)
  'Object_183', // Rear scuff/tow guard (VPLEP0447)
  'Object_200', // Rear tow hitch (VPLWY0084)
  'Object_187', // Side gear carrier chrome
  'Object_189', // Side gear carrier lock
  'Object_191', // Side gear carrier badge
  'Object_195', // Side gear carrier bracket
  'Object_197', // Side gear carrier box
]);

/**
 * Strip extra aftermarket components from defender.glb while keeping its body
 * geometry 100% intact with zero torn or missing meshes.
 */
function prepareDefenderModel(loaded: THREE.Group): void {
  const toRemove: THREE.Object3D[] = [];
  loaded.traverse((o) => {
    if (DEFENDER_EXTRA_NODES.has(o.name)) {
      toRemove.push(o);
    }
  });
  for (const obj of toRemove) {
    obj.parent?.remove(obj);
  }
}

/**
 * Build a car around a normalized GLB from the asset pipeline. The file is
 * already rotated (nose +Z), scaled to metres and grounded on y = 0, with
 * `wheel_*` hub pivots and optional `door_l` / `door_r` hinges baked in.
 */
export function buildGlbCar(spec: VehicleSpec, entry: GlbCarEntry): VehicleVisual {
  const root = new THREE.Group();
  const brakeMat = VEHICLE_MATERIALS.brake();
  const reverseMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: 0xffffff,
    emissiveIntensity: 0,
    roughness: 0.2,
  });
  const paint = makePaint(0x94a3b8, 0.16, 0.5);

  // Placeholder shell while the GLB streams in.
  const placeholder = new THREE.Group();
  box(placeholder, spec.half[0] * 1.9, spec.half[1] * 1.4, spec.half[2] * 1.9, paint, 0, 0.62, 0, 0.16);
  root.add(placeholder);

  // Lightweight 12-triangle shadow-caster hull (colorWrite:false so it is
  // 100% invisible to the camera while still casting a crisp ground shadow).
  const shadowHull = new THREE.Mesh(
    new THREE.BoxGeometry(spec.half[0] * 1.15, spec.half[1] * 0.9, spec.half[2] * 1.3),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  );
  shadowHull.position.set(0, spec.half[1] * 0.72, 0);
  shadowHull.castShadow = true;
  root.add(shadowHull);

  // Dynamic rear brake / reverse bars (kept procedural so they can glow).
  const barY = Math.max(0.3, Math.min(spec.half[1] * 1.05, 1.1));
  for (const side of [-1, 1]) {
    const brk = roundedBox(0.3, 0.06, 0.06, brakeMat, 0.015);
    brk.position.set(side * spec.half[0] * 0.6, barY, -(spec.half[2] + 0.01));
    root.add(brk);
    const rev = roundedBox(0.13, 0.05, 0.06, reverseMat, 0.015);
    rev.position.set(side * spec.half[0] * 0.34, barY - 0.07, -(spec.half[2] + 0.01));
    root.add(rev);
  }

  // True 1:1 real-world meter scale relative to the 6ft (1.83m) player
  // character, times the global fleet size multiplier.
  const glbScale = (spec.label === 'Bhima Off-Roader' ? 1.04 : 1.0) * VEHICLE_SIZE_K;
  const susp = spec.wheels[0].suspensionRest;
  const sagComp = Math.min(0.12, susp * 0.36);
  const groundDropY = -(susp + spec.wheels[0].radius - sagComp);

  const seatAnchor = new THREE.Object3D();
  const seatDrop = spec.label === 'F1 Racer' ? 0.04 : 0.06;
  seatAnchor.position.set(
    entry.seat[0] * glbScale,
    Math.max(0.14, entry.seat[1] * glbScale - seatDrop),
    entry.seat[2] * glbScale,
  );
  root.add(seatAnchor);

  const visual: VehicleVisual = {
    root,
    wheels: [],
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat: brakeMat,
    reverseLightMat: reverseMat,
    groundDropY,
    modelScale: glbScale,
    wheelsAreInPlace: true,
    inPlaceWheels: [],
  };

  void loadGlbCar(entry.file).then((model) => {
    if (!model) return;
    const loaded = model.clone(true);
    if (entry.file === 'defender.glb') {
      prepareDefenderModel(loaded);
    }
    loaded.scale.setScalar(glbScale);
    loaded.updateMatrixWorld(true);
    root.remove(placeholder);

    // Wheel/door pivots are computed in model-local space with the model not
    // yet parented, so spawn yaw on `root` can never leak into the axes.
    const hasRear2 = Boolean(loaded.getObjectByName('wheel_rl2'));
    const map = hasRear2 ? WHEEL_SPEC_6 : WHEEL_SPEC_4;
    for (const [name, specIndex] of Object.entries(map)) {
      const obj = loaded.getObjectByName(name);
      if (!obj || !obj.parent) continue;

      // Normalize any elliptical Y/Z aspect on F1 tyres around their true axle
      // without shifting the pivot position so all wheels stay aligned in arches.
      // Multi-primitive wheel nodes load as a Group (not a Mesh), so this must
      // traverse — the old direct mesh check silently never ran, leaving the
      // tyres visually "punctured" and wobbling up/down as they spun.
      if (entry.file.startsWith('f1-')) {
        obj.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh || !mesh.geometry) return;
          mesh.geometry = mesh.geometry.clone();
          mesh.geometry.computeBoundingBox();
          const bb = mesh.geometry.boundingBox;
          if (bb) {
            const sizeY = bb.max.y - bb.min.y;
            const sizeZ = bb.max.z - bb.min.z;
            if (sizeY > 0.01 && sizeZ > 0.01 && Math.abs(sizeY - sizeZ) / Math.max(sizeY, sizeZ) > 0.015) {
              const targetD = (sizeY + sizeZ) * 0.5;
              mesh.geometry.scale(1, targetD / sizeY, targetD / sizeZ);
            }
          }
        });
      }

      const objWorldQ = new THREE.Quaternion();
      obj.getWorldQuaternion(objWorldQ);
      const rootToObj = objWorldQ.clone().invert();
      const parentWorldQ = new THREE.Quaternion();
      obj.parent.getWorldQuaternion(parentWorldQ);
      const rootToParent = parentWorldQ.clone().invert();
      visual.inPlaceWheels!.push({
        object: obj,
        rest: obj.quaternion.clone(),
        restPos: obj.position.clone(),
        restLen: spec.wheels[specIndex]?.suspensionRest ?? 0.24,
        axle: new THREE.Vector3(1, 0, 0).applyQuaternion(rootToObj).normalize(),
        up: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToObj).normalize(),
        parentUp: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToParent).normalize(),
        specIndex,
      });
    }

    if (visual.inPlaceWheels!.length < 4) {
      console.warn(
        `[vehicles] ${entry.file}: only ${visual.inPlaceWheels!.length}/4 wheel pivots found`,
      );
    }

    for (const side of ['r', 'l'] as const) {
      const pivot = loaded.getObjectByName(`door_${side}`);
      if (!pivot || !pivot.parent) continue;
      visual.doors.push({
        pivot: pivot as THREE.Group,
        sign: side === 'r' ? 1 : -1,
        maxAngle: 0.95,
      });
    }

    // Freeze local matrices on all static sub-meshes (leaves only wheel/door pivots dynamic)
    const dynamicNodes = new Set<THREE.Object3D>();
    const markTreeDynamic = (node: THREE.Object3D): void => {
      node.traverse((sub) => dynamicNodes.add(sub));
    };
    for (const w of visual.inPlaceWheels ?? []) markTreeDynamic(w.object);
    for (const d of visual.doors) markTreeDynamic(d.pivot);
    loaded.traverse((child) => {
      if (!dynamicNodes.has(child)) {
        child.matrixAutoUpdate = false;
        child.updateMatrix();
      }
    });

    root.add(loaded);
  });

  return visual;
}

/**
 * Build a normalized GLB aircraft (nose +Z, grounded on y = 0) from `public/models/cars/`.
 */
export function buildGlbJet(
  spec: VehicleSpec,
  entry: GlbCarEntry,
  addAfterburners = false,
  jetScale = 1.3,
  yawOffset = 0,
): VehicleVisual {
  const root = new THREE.Group();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const placeholder = new THREE.Group();
  box(
    placeholder,
    spec.half[0] * 1.8,
    spec.half[1] * 1.1,
    spec.half[2] * 1.8,
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.5 }),
    0,
    0.85,
    0,
    0.15,
  );
  root.add(placeholder);

  const wheels: THREE.Group[] = spec.wheels.map(() => {
    const wg = new THREE.Group();
    wg.visible = false;
    return wg;
  });

  if (addAfterburners) {
    const burnerMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.78 });
    for (const sx of [-0.36, 0.36]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.4, 12), burnerMat);
      cone.rotation.x = -Math.PI / 2;
      cone.position.set(sx, 0.92, -(spec.half[2] + 0.45));
      cone.name = 'jet-afterburner';
      cone.visible = false;
      root.add(cone);
    }
  }

  const groundDropY = -(spec.wheels[0].suspensionRest + spec.wheels[0].radius - 0.04);
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(
    entry.seat[0] * jetScale * VEHICLE_SIZE_K,
    Math.max(0.28, entry.seat[1] * jetScale * VEHICLE_SIZE_K - 0.16),
    entry.seat[2] * jetScale * VEHICLE_SIZE_K,
  );
  root.add(seatAnchor);

  void loadGlbCar(entry.file).then((model) => {
    if (!model) return;
    const loaded = model.clone(true);
    loaded.scale.setScalar(jetScale * VEHICLE_SIZE_K);
    if (yawOffset !== 0) loaded.rotation.y = yawOffset;
    root.remove(placeholder);
    root.add(loaded);
  });

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat: brakeMat,
    groundDropY,
  };
}

/**
 * Every vehicle visual in the game, generated in code.
 *
 * Each builder returns a root group plus the anchors the runtime needs: the
 * wheels in `spec.wheels` order, the hinged doors, the driver's seat anchor
 * and the brake-light material. Kits are local +Z forward / +X right, matching
 * the physics chassis.
 */
/** A wheel that is part of a loaded model rather than generated by us. */
export interface InPlaceWheel {
  object: THREE.Object3D;
  /** The node's authored local rotation, restored before each spin. */
  rest: THREE.Quaternion;
  /** The node's authored local position, offset along `up` by suspension travel. */
  restPos: THREE.Vector3;
  /** Nominal suspension rest length from the vehicle spec. */
  restLen: number;
  /** Car's right axis, expressed in the wheel's parent space. */
  axle: THREE.Vector3;
  /** Car's up axis, expressed in the wheel's own local space (for steering). */
  up: THREE.Vector3;
  /** Car's up axis, expressed in the wheel's parent space (for suspension travel). */
  parentUp: THREE.Vector3;
  /** Optional physics wheel index when multiple visual wheels share one axle (e.g. dual rear bus tires). */
  specIndex?: number;
}

export interface VehicleVisual {
  root: THREE.Group;
  /** One entry per `spec.wheels`, same order. */
  wheels: THREE.Group[];
  doors: DoorBuild[];
  seatAnchor: THREE.Object3D;
  steeringWheel: THREE.Group | null;
  brakeLightMat: THREE.MeshStandardMaterial;
  reverseLightMat?: THREE.MeshStandardMaterial;
  /**
   * Vertical shift applied to `root` so the modelled tyres sit on the physics
   * ground plane. The chassis origin is one suspension length plus one tyre
   * radius above the ground, which the builders do not know about.
   */
  groundDropY?: number;
  /** Visual scale applied to the loaded GLB inside `root`. */
  modelScale?: number;
  /** True when the wheels belong to the model and must only be rotated. */
  wheelsAreInPlace?: boolean;
  inPlaceWheels?: InPlaceWheel[];
  /** Rear hydraulic cargo ramp pivot (C-17 Globemaster). */
  cargoRampPivot?: THREE.Group;
}

let cachedSupercar: Promise<THREE.Group | null> | null = null;
const glbCache = new Map<string, Promise<THREE.Group | null>>();

function loadNormalizedGlb(
  url: string,
  targetLength: number,
  rotateY = Math.PI,
  forceRotateY = false,
): Promise<THREE.Group | null> {
  const existing = glbCache.get(url);
  if (existing) return existing;

  const draco = new DRACOLoader();
  draco.setDecoderPath('/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);

  const p = loadGltfWithCache(loader, url)
    .then((gltf) => {
      const root = gltf.scene.clone(true);
      const raw = new THREE.Box3().setFromObject(root);
      const rawSize = new THREE.Vector3();
      raw.getSize(rawSize);
      if (forceRotateY) {
        root.rotation.y = rotateY;
      } else if (rawSize.x > rawSize.z) {
        root.rotation.y = -Math.PI / 2;
      } else if (rotateY !== 0) {
        root.rotation.y = rotateY;
      }
      root.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      const centre = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(centre);

      const scale = (size.z > 0.01 ? targetLength / size.z : 1) * VEHICLE_SIZE_K;
      root.scale.multiplyScalar(scale);
      root.position.set(-centre.x * scale, -box.min.y * scale, -centre.z * scale);
      root.updateMatrixWorld(true);

      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          const isSmallDetail = /seat|frame|cushion|back|shell|headrest|arm|handrail|tray|buckle|belt|dash|steering|rim|lip|barrel|glass|lamp|light|handle|gap/i.test(
            mesh.name,
          );
          mesh.castShadow = !isSmallDetail;
          mesh.receiveShadow = !isSmallDetail;
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (mat && 'envMapIntensity' in mat) mat.envMapIntensity = 1.0;
        }
      });
      return root;
    })
    .catch((err: unknown) => {
      console.error(`GLB model failed to load (${url}):`, err);
      return null;
    });

  glbCache.set(url, p);
  return p;
}

function loadSupercarModel(): Promise<THREE.Group | null> {
  if (!cachedSupercar) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    cachedSupercar = loadGltfWithCache(loader, '/models/CarConcept.glb')
      .then((gltf) => {
        const root = gltf.scene.clone(true);

        // Normalise: long axis onto Z, tyres on the ground.
        const raw = new THREE.Box3().setFromObject(root);
        const rawSize = new THREE.Vector3();
        raw.getSize(rawSize);
        if (rawSize.x > rawSize.z) {
          root.rotation.y = -Math.PI / 2;
          root.updateMatrixWorld(true);
        }

        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const centre = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(centre);

        const scale = size.z > 0.01 ? 4.55 / size.z : 1;
        root.scale.multiplyScalar(scale);
        root.position.set(-centre.x * scale, -box.min.y * scale, -centre.z * scale);
        root.updateMatrixWorld(true);

        // CarConcept.glb exports the front wheels pre-steered -30 deg to the right.
        // Straighten them to 0 deg in car-space (+Y up) so rest pose is dead straight.
        for (const frontName of ['WheelFrontL', 'WheelFrontR']) {
          const fw = root.getObjectByName(frontName);
          if (fw) {
            const fwWorldQ = new THREE.Quaternion();
            fw.getWorldQuaternion(fwWorldQ).invert();
            const carUpInLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(fwWorldQ).normalize();
            fw.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(carUpInLocal, Math.PI / 6));
          }
        }
        root.updateMatrixWorld(true);

        root.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            const mat = mesh.material as THREE.MeshStandardMaterial;
            if (mat && 'envMapIntensity' in mat) mat.envMapIntensity = 1.0;
            if (mat && /paint|body/i.test(mat.name)) {
              if (typeof mat.roughness === 'number') mat.roughness = Math.max(0.32, mat.roughness);
              if ('clearcoat' in mat && typeof mat.clearcoat === 'number') {
                mat.clearcoat = Math.min(0.65, mat.clearcoat);
              }
              if ('clearcoatRoughness' in mat && typeof mat.clearcoatRoughness === 'number') {
                mat.clearcoatRoughness = Math.max(0.14, mat.clearcoatRoughness);
              }
            }
          }
        });
        return root;
      })
      .catch((err: unknown) => {
        console.error('Supercar model failed to load:', err);
        return null;
      });
  }
  return cachedSupercar.then((base) => (base ? base.clone(true) : null));
}

/** Local helper: create a rounded box and drop it at a position. */
function at(
  parent: THREE.Object3D,
  mesh: THREE.Mesh,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.Mesh {
  mesh.position.set(x, y, z);
  if (rx || ry || rz) mesh.rotation.set(rx, ry, rz);
  parent.add(mesh);
  return mesh;
}

function box(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  r = 0.05,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.Mesh {
  return at(parent, roundedBox(w, h, d, mat, r), x, y, z, rx, ry, rz);
}

/** Shared lamp geometry so every vehicle's lights read the same. */
function lights(
  root: THREE.Group,
  halfWidth: number,
  z: number,
  y: number,
  front: boolean,
  wide = 0.42,
  tall = 0.16,
): THREE.MeshStandardMaterial {
  const lens = front ? VEHICLE_MATERIALS.headlight() : VEHICLE_MATERIALS.tail();
  const housing = VEHICLE_MATERIALS.darkTrim();
  for (const side of [-1, 1]) {
    const lamp = makeLamp(wide, tall, 0.1, lens, housing);
    lamp.position.set(side * (halfWidth - wide * 0.72), y, z);
    root.add(lamp);
  }
  return lens;
}

/** A pair of door mirrors. */
function mirrors(root: THREE.Group, halfWidth: number, y: number, z: number, mat: THREE.Material): void {
  for (const side of [-1, 1]) {
    const stalk = roundedBox(0.13, 0.03, 0.03, mat, 0.01);
    stalk.position.set(side * (halfWidth + 0.05), y, z);
    root.add(stalk);
    const glass = roundedBox(0.06, 0.1, 0.16, mat, 0.02);
    glass.position.set(side * (halfWidth + 0.1), y + 0.02, z);
    root.add(glass);
  }
}

/** Front and rear number plates. */
function plates(root: THREE.Group, plateTex: THREE.CanvasTexture, frontZ: number, rearZ: number, y: number): void {
  const mat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.45 });
  const p = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.11), mat);
  p.position.set(0, y, frontZ);
  root.add(p);
  const r = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.11), mat);
  r.position.set(0, y, rearZ);
  r.rotation.y = Math.PI;
  root.add(r);
}

/** Interior: tub, seats, dashboard and steering wheel. */
function interior(
  root: THREE.Group,
  opts: {
    width: number;
    length: number;
    sillY: number;
    roofY: number;
    seatZ: number;
    seatWidth: number;
    seatX: number;
    passengerX: number;
    dashZ: number;
    columnZ: number;
    columnY: number;
    wheelRadius: number;
  },
): { seatAnchor: THREE.Object3D; steeringWheel: THREE.Group } {
  const leather = VEHICLE_MATERIALS.leather();
  const cabin = VEHICLE_MATERIALS.cabin();

  const tub = makeInterior(
    opts.width * 0.92,
    opts.length,
    opts.sillY,
    opts.roofY,
    cabin,
    cabin,
  );
  root.add(tub);

  const driver = makeSeat(opts.seatWidth, leather, { depth: 0.5, backHeight: 0.6 });
  driver.position.set(opts.seatX, opts.sillY + 0.06, opts.seatZ);
  root.add(driver);

  const passenger = makeSeat(opts.seatWidth, leather, { depth: 0.5, backHeight: 0.6 });
  passenger.position.set(opts.passengerX, opts.sillY + 0.06, opts.seatZ);
  root.add(passenger);

  // Rear bench.
  const bench = makeSeat(opts.width * 0.7, leather, {
    depth: 0.46,
    backHeight: 0.56,
    headrest: false,
  });
  bench.position.set(0, opts.sillY + 0.06, opts.seatZ - 0.92);
  root.add(bench);

  // Dashboard.
  box(root, opts.width * 0.86, 0.2, 0.34, cabin, 0, opts.columnY - 0.08, opts.dashZ, 0.04);

  const wheel = makeSteeringWheel(
    opts.wheelRadius,
    VEHICLE_MATERIALS.darkTrim(),
    VEHICLE_MATERIALS.chrome(),
  );
  wheel.position.set(opts.seatX, opts.columnY, opts.columnZ);
  wheel.rotation.x = Math.PI * 0.36;
  root.add(wheel);

  const seatAnchor = new THREE.Object3D();
  // Sit low on the cushion so the driver's head stays well below the roofline.
  seatAnchor.position.set(opts.seatX, opts.sillY + 0.02, opts.seatZ + 0.12);
  root.add(seatAnchor);

  return { seatAnchor, steeringWheel: wheel };
}

/** Drop wheels onto the chassis-local hard points from the physics spec. */
function placeWheels(
  root: THREE.Group,
  spec: VehicleSpec,
  style: { rim?: THREE.Material; widthFactor?: number } = {},
): THREE.Group[] {
  const tyreMat = VEHICLE_MATERIALS.tyre();
  const rimMat = style.rim ?? VEHICLE_MATERIALS.rim();
  const wf = style.widthFactor ?? 1;
  const wheels: THREE.Group[] = [];
  for (const w of spec.wheels) {
    const width = w.radius * 0.72 * wf;
    const g = makeWheel(w.radius, width, tyreMat, rimMat);
    g.position.set(w.mount[0], w.mount[1], w.mount[2]);
    root.add(g);
    wheels.push(g);
  }
  return wheels;
}

// ---------------------------------------------------------------------------
// Hatchback
// ---------------------------------------------------------------------------
function buildHatchback(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0xd94f2b, 0.24, 0.3);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const chrome = VEHICLE_MATERIALS.chrome();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.72;
  const sillY = 0.36;
  const beltY = 1.02;
  const roofY = 1.5;

  // Lower body: one continuous mass from bumper to bumper.
  box(root, W, 0.66, 3.94, paint, 0, 0.62, 0, 0.14);
  // Bonnet.
  box(root, W * 0.97, 0.22, 0.95, paint, 0, 1.0, 1.36, 0.09, -0.06);
  // Tailgate mass.
  box(root, W * 0.98, 0.62, 0.5, paint, 0, 0.95, -1.72, 0.1);

  // Cabin sides with two door apertures.
  const cabin = buildCabinSide({
    sign: 1,
    surfaceX: W / 2 - 0.02,
    bodyMat: paint,
    doorTrimMat: dark,
    glassMat: glass,
    apertures: [
      { z: 0.62, width: 0.86, bottomY: sillY, height: beltY - sillY + 0.34 },
      { z: -0.3, width: 0.84, bottomY: sillY, height: beltY - sillY + 0.3 },
    ],
    cabinZFront: 1.05,
    cabinZBack: -0.76,
    sillY,
    roofY,
    thickness: 0.09,
  });
  root.add(cabin.group);
  const leftCabin = buildCabinSide({
    sign: -1,
    surfaceX: -W / 2 + 0.02,
    bodyMat: paint,
    doorTrimMat: dark,
    glassMat: glass,
    apertures: [
      { z: 0.62, width: 0.86, bottomY: sillY, height: beltY - sillY + 0.34 },
      { z: -0.3, width: 0.84, bottomY: sillY, height: beltY - sillY + 0.3 },
    ],
    cabinZFront: 1.05,
    cabinZBack: -0.76,
    sillY,
    roofY,
    thickness: 0.09,
  });
  root.add(leftCabin.group);

  // Roof.
  box(root, W * 0.94, 0.1, 1.85, paint, 0, roofY - 0.02, 0.16, 0.06);
  // Windscreen and rear glass.
  box(root, W * 0.88, 0.56, 0.06, glass, 0, 1.26, 1.02, 0.02, -0.42);
  box(root, W * 0.86, 0.46, 0.06, glass, 0, 1.22, -0.78, 0.02, 0.34);

  // Bumpers, grille, lamps.
  box(root, W * 0.99, 0.3, 0.22, dark, 0, 0.44, 1.94, 0.08);
  box(root, W * 0.99, 0.32, 0.22, dark, 0, 0.46, -1.94, 0.08);
  box(root, W * 0.52, 0.16, 0.06, chrome, 0, 0.86, 1.96, 0.02);
  lights(root, W / 2, 1.95, 0.98, true, 0.4, 0.15);
  lights(root, W / 2, -1.96, 1.06, false, 0.3, 0.22);
  mirrors(root, W / 2, 1.14, 0.86, dark);

  // Brake lamps brighten with the pedal.
  for (const side of [-1, 1]) {
    const b = roundedBox(0.3, 0.19, 0.07, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.24), 1.06, -1.99);
    root.add(b);
  }

  const seat = interior(root, {
    width: W,
    length: 1.95,
    sillY,
    roofY,
    seatZ: 0.42,
    seatWidth: 0.46,
    seatX: 0.38,
    passengerX: -0.38,
    dashZ: 0.94,
    columnZ: 0.76,
    columnY: 0.98,
    wheelRadius: 0.19,
  });

  plates(root, makePlateTexture('DL 8C AB 4471'), 2.02, -2.02, 0.5);
  const wheels = placeWheels(root, spec);

  return {
    root,
    wheels,
    doors: [...cabin.doors, ...leftCabin.doors],
    seatAnchor: seat.seatAnchor,
    steeringWheel: seat.steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Sedan
// ---------------------------------------------------------------------------
function buildSedan(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0xf2f5f8, 0.2, 0.4);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const chrome = VEHICLE_MATERIALS.chrome();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.76;
  const sillY = 0.36;
  const beltY = 1.0;
  const roofY = 1.46;

  box(root, W, 0.68, 4.5, paint, 0, 0.64, 0, 0.15);
  box(root, W * 0.96, 0.2, 1.24, paint, 0, 1.0, 1.42, 0.09, -0.04);
  box(root, W * 0.97, 0.24, 0.92, paint, 0, 1.02, -1.6, 0.1, 0.05);

  const apertures = [
    { z: 0.66, width: 0.92, bottomY: sillY, height: beltY - sillY + 0.3 },
    { z: -0.36, width: 0.92, bottomY: sillY, height: beltY - sillY + 0.26 },
  ];
  const right = buildCabinSide({
    sign: 1,
    surfaceX: W / 2 - 0.02,
    bodyMat: paint,
    doorTrimMat: dark,
    glassMat: glass,
    apertures,
    cabinZFront: 1.18,
    cabinZBack: -0.92,
    sillY,
    roofY,
    thickness: 0.09,
  });
  const left = buildCabinSide({
    sign: -1,
    surfaceX: -W / 2 + 0.02,
    bodyMat: paint,
    doorTrimMat: dark,
    glassMat: glass,
    apertures,
    cabinZFront: 1.18,
    cabinZBack: -0.92,
    sillY,
    roofY,
    thickness: 0.09,
  });
  root.add(right.group, left.group);

  box(root, W * 0.93, 0.1, 2.06, paint, 0, roofY - 0.02, 0.12, 0.06);
  box(root, W * 0.87, 0.6, 0.06, glass, 0, 1.22, 1.14, 0.02, -0.5);
  box(root, W * 0.85, 0.42, 0.06, glass, 0, 1.2, -1.06, 0.02, 0.62);

  box(root, W * 0.99, 0.3, 0.22, dark, 0, 0.44, 2.24, 0.08);
  box(root, W * 0.99, 0.32, 0.22, dark, 0, 0.46, -2.24, 0.08);
  box(root, W * 0.46, 0.2, 0.06, chrome, 0, 0.9, 2.26, 0.02);
  lights(root, W / 2, 2.25, 0.98, true, 0.46, 0.15);
  lights(root, W / 2, -2.26, 1.06, false, 0.36, 0.2);
  mirrors(root, W / 2, 1.12, 1.0, dark);

  for (const side of [-1, 1]) {
    const b = roundedBox(0.34, 0.2, 0.07, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.26), 1.06, -2.29);
    root.add(b);
  }

  const seat = interior(root, {
    width: W,
    length: 2.2,
    sillY,
    roofY,
    seatZ: 0.44,
    seatWidth: 0.48,
    seatX: 0.4,
    passengerX: -0.4,
    dashZ: 1.06,
    columnZ: 0.88,
    columnY: 0.96,
    wheelRadius: 0.19,
  });

  plates(root, makePlateTexture('MH 02 BQ 7788'), 2.32, -2.32, 0.5);
  const wheels = placeWheels(root, spec);

  return {
    root,
    wheels,
    doors: [...right.doors, ...left.doors],
    seatAnchor: seat.seatAnchor,
    steeringWheel: seat.steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Boxy full-size SUV (Scorpio class)
// ---------------------------------------------------------------------------
function buildBoxySuv(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0xe8eaec, 0.3, 0.25);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const chrome = VEHICLE_MATERIALS.chrome();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.9;
  const sillY = 0.62;
  const beltY = 1.5;
  const roofY = 1.92;

  // Tall, upright body â€” the defining trait of this class.
  box(root, W, 1.0, 4.62, paint, 0, 1.06, 0, 0.12);
  // Flat bonnet.
  box(root, W * 0.97, 0.2, 1.28, paint, 0, 1.58, 1.62, 0.08, -0.02);
  // Rear quarter.
  box(root, W, 0.98, 0.66, paint, 0, 1.06, -2.0, 0.1);

  const apertures = [
    { z: 0.78, width: 0.94, bottomY: sillY, height: beltY - sillY + 0.26 },
    { z: -0.24, width: 0.94, bottomY: sillY, height: beltY - sillY + 0.26 },
  ];
  const mkSide = (sign: number) =>
    buildCabinSide({
      sign,
      surfaceX: (sign * W) / 2 - sign * 0.02,
      bodyMat: paint,
      doorTrimMat: dark,
      glassMat: glass,
      apertures,
      cabinZFront: 1.28,
      cabinZBack: -1.14,
      sillY,
      roofY,
      thickness: 0.1,
    });
  const right = mkSide(1);
  const left = mkSide(-1);
  root.add(right.group, left.group);

  box(root, W * 0.96, 0.12, 2.5, paint, 0, roofY - 0.02, 0.06, 0.06);
  // Steeply raked only slightly â€” a boxy windscreen.
  box(root, W * 0.9, 0.66, 0.07, glass, 0, 1.72, 1.32, 0.02, -0.22);
  box(root, W * 0.9, 0.5, 0.07, glass, 0, 1.7, -1.16, 0.02, 0.1);

  // Chunky bumpers and a big chrome grille.
  box(root, W * 1.0, 0.44, 0.3, dark, 0, 0.62, 2.28, 0.08);
  box(root, W * 1.0, 0.4, 0.26, dark, 0, 0.66, -2.28, 0.08);
  box(root, W * 0.6, 0.34, 0.08, chrome, 0, 1.34, 2.3, 0.02);
  box(root, W * 0.66, 0.1, 0.06, chrome, 0, 1.58, 2.3, 0.02);

  lights(root, W / 2, 2.3, 1.54, true, 0.44, 0.2);
  lights(root, W / 2, -2.3, 1.62, false, 0.26, 0.42);
  mirrors(root, W / 2, 1.66, 1.08, dark);

  // Roof rails and a side step â€” both very Indian-SUV.
  for (const side of [-1, 1]) {
    box(root, 0.08, 0.08, 2.1, dark, side * (W / 2 - 0.2), roofY + 0.08, 0.0, 0.03);
    box(root, 0.3, 0.07, 1.4, dark, side * (W / 2 + 0.08), 0.5, 0.05, 0.03);
  }

  for (const side of [-1, 1]) {
    const b = roundedBox(0.26, 0.44, 0.08, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.2), 1.62, -2.33);
    root.add(b);
  }

  const seat = interior(root, {
    width: W,
    length: 2.4,
    sillY,
    roofY,
    seatZ: 0.5,
    seatWidth: 0.5,
    seatX: 0.42,
    passengerX: -0.42,
    dashZ: 1.2,
    columnZ: 1.0,
    columnY: 1.3,
    wheelRadius: 0.21,
  });

  plates(root, makePlateTexture('RJ 14 CV 9021'), 2.36, -2.36, 0.68);
  const wheels = placeWheels(root, spec, { rim: VEHICLE_MATERIALS.rimDark() });

  return {
    root,
    wheels,
    doors: [...right.doors, ...left.doors],
    seatAnchor: seat.seatAnchor,
    steeringWheel: seat.steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Premium 7-seat 4x4 (Fortuner Legender class)
// ---------------------------------------------------------------------------
function buildPremiumSuv(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0x14181d, 0.18, 0.55);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const chrome = VEHICLE_MATERIALS.chrome();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.86;
  const sillY = 0.6;
  const beltY = 1.44;
  const roofY = 1.84;

  box(root, W, 1.0, 4.8, paint, 0, 1.04, 0, 0.14);
  box(root, W * 0.96, 0.22, 1.36, paint, 0, 1.54, 1.68, 0.09, -0.05);
  box(root, W * 0.99, 1.0, 0.7, paint, 0, 1.04, -2.05, 0.1);

  const apertures = [
    { z: 0.82, width: 0.96, bottomY: sillY, height: beltY - sillY + 0.24 },
    { z: -0.22, width: 0.96, bottomY: sillY, height: beltY - sillY + 0.24 },
  ];
  const mkSide = (sign: number) =>
    buildCabinSide({
      sign,
      surfaceX: (sign * W) / 2 - sign * 0.02,
      bodyMat: paint,
      doorTrimMat: dark,
      glassMat: glass,
      apertures,
      cabinZFront: 1.36,
      cabinZBack: -1.2,
      sillY,
      roofY,
      thickness: 0.1,
    });
  const right = mkSide(1);
  const left = mkSide(-1);
  root.add(right.group, left.group);

  box(root, W * 0.94, 0.12, 2.62, paint, 0, roofY - 0.02, 0.08, 0.06);
  // Floating-roof look: darken the D-pillar with a trim panel.
  box(root, W * 0.97, 0.62, 0.5, glass, 0, 1.68, -1.28, 0.02, 0.12);
  box(root, W * 0.9, 0.68, 0.07, glass, 0, 1.68, 1.4, 0.02, -0.34);

  box(root, W * 1.0, 0.46, 0.32, dark, 0, 0.6, 2.4, 0.08);
  box(root, W * 1.0, 0.42, 0.28, dark, 0, 0.64, -2.4, 0.08);
  // Big chrome slatted grille.
  box(root, W * 0.66, 0.4, 0.1, chrome, 0, 1.32, 2.42, 0.02);
  for (let i = 0; i < 3; i++) {
    box(root, W * 0.62, 0.05, 0.06, chrome, 0, 1.2 + i * 0.12, 2.44, 0.01);
  }

  lights(root, W / 2, 2.42, 1.5, true, 0.5, 0.18);
  lights(root, W / 2, -2.42, 1.58, false, 0.3, 0.34);
  mirrors(root, W / 2, 1.56, 1.12, dark);

  for (const side of [-1, 1]) {
    box(root, 0.1, 0.1, 2.3, dark, side * (W / 2 - 0.22), roofY + 0.07, 0.0, 0.03);
    box(root, 0.34, 0.08, 1.6, chrome, side * (W / 2 + 0.1), 0.46, 0.1, 0.03);
  }

  for (const side of [-1, 1]) {
    const b = roundedBox(0.24, 0.36, 0.08, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.22), 1.58, -2.45);
    root.add(b);
  }

  const seat = interior(root, {
    width: W,
    length: 2.5,
    sillY,
    roofY,
    seatZ: 0.54,
    seatWidth: 0.5,
    seatX: 0.42,
    passengerX: -0.42,
    dashZ: 1.28,
    columnZ: 1.08,
    columnY: 1.26,
    wheelRadius: 0.21,
  });

  plates(root, makePlateTexture('KA 05 MJ 3311'), 2.48, -2.48, 0.66);
  const wheels = placeWheels(root, spec, { rim: VEHICLE_MATERIALS.rimDark() });

  return {
    root,
    wheels,
    doors: [...right.doors, ...left.doors],
    seatAnchor: seat.seatAnchor,
    steeringWheel: seat.steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Retro off-roader (Defender class)
// ---------------------------------------------------------------------------
export function buildOffroader(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0x4a5d3f, 0.34, 0.2);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.98;
  const sillY = 0.72;
  const beltY = 1.62;
  const roofY = 2.02;

  // Slab-sided, near-vertical panels.
  box(root, W, 1.06, 4.56, paint, 0, 1.2, 0, 0.06);
  box(root, W * 0.98, 0.18, 1.5, paint, 0, 1.76, 1.5, 0.05, 0.0);
  box(root, W, 1.04, 0.5, paint, 0, 1.2, -2.02, 0.05);

  const apertures = [
    { z: 0.52, width: 1.06, bottomY: sillY, height: beltY - sillY + 0.2 },
    { z: -0.72, width: 0.98, bottomY: sillY, height: beltY - sillY + 0.2 },
  ];
  const mkSide = (sign: number) =>
    buildCabinSide({
      sign,
      surfaceX: (sign * W) / 2 - sign * 0.02,
      bodyMat: paint,
      doorTrimMat: dark,
      glassMat: glass,
      apertures,
      cabinZFront: 1.06,
      cabinZBack: -1.32,
      sillY,
      roofY,
      thickness: 0.08,
    });
  const right = mkSide(1);
  const left = mkSide(-1);
  root.add(right.group, left.group);

  // Alpine-style roof: a slight step up over the cabin.
  box(root, W * 0.97, 0.12, 2.5, paint, 0, roofY - 0.02, -0.1, 0.04);
  box(root, W * 0.88, 0.72, 0.07, glass, 0, 1.9, 1.08, 0.02, -0.12);
  box(root, W * 0.88, 0.6, 0.07, glass, 0, 1.9, -1.34, 0.02, 0.05);

  // Exposed hinges, spare wheel on the back, roof rack.
  for (const side of [-1, 1]) {
    for (const z of [1.02, -0.16, -1.18]) {
      box(root, 0.07, 0.16, 0.07, dark, side * (W / 2 + 0.02), 1.4, z, 0.02);
    }
    // Roof rack rails.
    box(root, 0.09, 0.1, 2.3, dark, side * (W / 2 - 0.16), roofY + 0.1, -0.1, 0.03);
  }
  for (const z of [0.9, -1.1]) {
    box(root, W * 0.9, 0.07, 0.08, dark, 0, roofY + 0.16, z, 0.03);
  }

  box(root, W * 1.0, 0.5, 0.34, dark, 0, 0.76, 2.24, 0.08);
  box(root, W * 1.0, 0.42, 0.3, dark, 0, 0.8, -2.24, 0.08);

  // Round lamps in a square housing â€” the signature face.
  const lens = VEHICLE_MATERIALS.headlight();
  for (const side of [-1, 1]) {
    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.09, 16), dark);
    bezel.rotation.x = Math.PI / 2;
    bezel.position.set(side * (W / 2 - 0.3), 1.6, 2.26);
    root.add(bezel);
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.1, 16), lens);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(side * (W / 2 - 0.3), 1.6, 2.28);
    root.add(lamp);
    const small = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.08, 12), VEHICLE_MATERIALS.indicator());
    small.rotation.x = Math.PI / 2;
    small.position.set(side * (W / 2 - 0.62), 1.6, 2.26);
    root.add(small);
  }
  for (const side of [-1, 1]) {
    const b = roundedBox(0.16, 0.34, 0.07, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.2), 1.68, -2.28);
    root.add(b);
  }
  mirrors(root, W / 2, 1.78, 1.02, dark);

  // Rear-mounted spare.
  const spare = makeWheel(0.38, 0.26, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rimDark());
  spare.rotation.y = Math.PI / 2;
  spare.position.set(0.34, 1.12, -2.36);
  root.add(spare);

  const seat = interior(root, {
    width: W,
    length: 2.4,
    sillY,
    roofY,
    seatZ: 0.34,
    seatWidth: 0.5,
    seatX: 0.4,
    passengerX: -0.4,
    dashZ: 1.0,
    columnZ: 0.84,
    columnY: 1.34,
    wheelRadius: 0.22,
  });

  plates(root, makePlateTexture('HP 34 T 8890'), 2.3, -2.3, 0.76);
  const wheels = placeWheels(root, spec, { rim: VEHICLE_MATERIALS.rimDark(), widthFactor: 1.1 });

  return {
    root,
    wheels,
    doors: [...right.doors, ...left.doors],
    seatAnchor: seat.seatAnchor,
    steeringWheel: seat.steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Auto rickshaw
// ---------------------------------------------------------------------------
function buildAuto(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const green = makePaint(0x0f6b35, 0.3, 0.2);
  const yellow = makePaint(0xf4c430, 0.34, 0.12);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const chrome = VEHICLE_MATERIALS.chrome();
  const glass = VEHICLE_MATERIALS.glass();
  const canvas = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.94 });
  const brakeMat = VEHICLE_MATERIALS.brake();

  // Floorboard and rear cabin.
  box(root, 1.34, 0.14, 1.95, dark, 0, 0.36, -0.22, 0.04);
  box(root, 1.32, 0.66, 1.3, green, 0, 0.76, -0.58, 0.1);
  box(root, 1.35, 0.14, 1.32, yellow, 0, 0.94, -0.58, 0.05);

  // Front apron and nose.
  const cowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 0.78, 18), green);
  cowl.position.set(0, 0.84, 0.92);
  cowl.castShadow = true;
  root.add(cowl);
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.46, 0.16, 18), yellow);
  nose.position.set(0, 1.14, 0.92);
  root.add(nose);

  // Arched canvas canopy.
  const canopy = new THREE.Mesh(
    new THREE.CylinderGeometry(0.72, 0.72, 2.16, 16, 1, false, 0, Math.PI),
    canvas,
  );
  canopy.rotation.set(0, Math.PI / 2, Math.PI / 2);
  canopy.scale.set(1, 1, 0.46);
  canopy.position.set(0, 1.76, -0.2);
  canopy.castShadow = true;
  root.add(canopy);

  box(root, 1.3, 0.74, 0.07, canvas, 0, 1.42, -1.22, 0.03);
  box(root, 0.66, 0.3, 0.09, glass, 0, 1.46, -1.24, 0.02);
  box(root, 0.96, 0.66, 0.05, glass, 0, 1.46, 0.9, 0.02, -0.16);

  for (const [px, pz] of [
    [-0.62, -1.18],
    [0.62, -1.18],
    [-0.46, 0.84],
    [0.46, 0.84],
  ]) {
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.8, 10), dark);
    pillar.position.set(px, 1.44, pz);
    root.add(pillar);
  }

  // Seats, fare meter and grab rails.
  const leather = VEHICLE_MATERIALS.leather();
  box(root, 0.54, 0.16, 0.44, leather, 0, 0.62, 0.26, 0.05);
  box(root, 1.2, 0.22, 0.54, leather, 0, 0.7, -0.82, 0.06);
  box(root, 1.2, 0.42, 0.12, leather, 0, 0.96, -1.1, 0.05);
  box(root, 0.14, 0.18, 0.1, dark, 0.35, 1.18, 0.72, 0.02);
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.92, 8), chrome);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(side * 0.72, 1.14, -0.5);
    root.add(rail);
  }

  // Headlamp and indicators.
  const lamp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.115, 0.115, 0.1, 16),
    VEHICLE_MATERIALS.headlight(),
  );
  lamp.rotation.x = Math.PI / 2;
  lamp.position.set(0, 0.86, 1.38);
  root.add(lamp);
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.07, 16), chrome);
  bezel.rotation.x = Math.PI / 2;
  bezel.position.set(0, 0.86, 1.35);
  root.add(bezel);
  for (const side of [-1, 1]) {
    const ind = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), VEHICLE_MATERIALS.indicator());
    ind.position.set(side * 0.36, 0.98, 1.28);
    root.add(ind);
    const b = roundedBox(0.2, 0.11, 0.06, brakeMat, 0.02);
    b.position.set(side * 0.5, 0.72, -1.26);
    root.add(b);
  }

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.62, 0.26);
  root.add(seatAnchor);

  const steeringWheel = makeSteeringWheel(0.17, dark, chrome);
  steeringWheel.position.set(0, 1.0, -0.42);
  steeringWheel.rotation.x = Math.PI * 0.28;
  root.add(steeringWheel);

  plates(root, makePlateTexture('UP 32 AT 5566'), 1.42, -1.3, 0.5);
  const hornDecal = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.45),
    new THREE.MeshBasicMaterial({ map: makeHornOkPleaseTexture('auto') }),
  );
  hornDecal.position.set(0, 0.96, -1.27);
  hornDecal.rotation.y = Math.PI;
  root.add(hornDecal);
  const wheels = placeWheels(root, spec, { rim: VEHICLE_MATERIALS.rim() });

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// City bus
// ---------------------------------------------------------------------------
export function buildBus(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const paint = makePaint(0x1d4ed8, 0.28, 0.3);
  const white = makePaint(0xeef2f6, 0.3, 0.2);
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const chrome = VEHICLE_MATERIALS.chrome();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 2.55;
  const floorY = 1.28;
  const roofY = 3.4;

  // Body shell: skirt, glazed saloon, roof.
  box(root, W, 0.72, 11.82, dark, 0, 0.74, 0, 0.08);
  box(root, W, 0.5, 11.82, paint, 0, 1.36, 0, 0.08);
  box(root, W, 0.34, 11.82, white, 0, 2.98, 0, 0.08);
  box(root, W * 0.98, 0.16, 11.7, white, 0, roofY - 0.06, 0, 0.1);

  // Long glazing band down each side.
  for (const side of [-1, 1]) {
    box(root, 0.06, 1.14, 10.4, glass, side * (W / 2 - 0.01), 2.16, -0.1, 0.02);
    // Window pillars.
    for (let z = -5; z <= 5; z += 1.25) {
      box(root, 0.09, 1.16, 0.1, paint, side * (W / 2 - 0.02), 2.16, z, 0.02);
    }
  }

  // Wraparound windscreen and rear window.
  box(root, W * 0.94, 1.4, 0.08, glass, 0, 2.2, 5.88, 0.03, -0.1);
  box(root, W * 0.9, 1.0, 0.08, glass, 0, 2.3, -5.9, 0.03, 0.06);

  // Front door and rear door (pneumatic, hinged at the front edge).
  const doors: DoorBuild[] = [];
  for (const side of [-1, 1]) {
    for (const z of [4.6, 0.4]) {
      const d = makeDoor({
        surfaceX: side * (W / 2 - 0.04),
        z,
        bottomY: 0.9,
        width: 1.15,
        height: 2.36,
        thickness: 0.11,
        sign: side,
        bodyMat: paint,
        trimMat: dark,
        glassMat: glass,
        glassTop: 1.1,
        maxAngle: 1.15,
      });
      root.add(d.pivot);
      doors.push(d);
    }
  }

  // Bumpers, destination board and lamps.
  box(root, W * 1.01, 0.5, 0.34, dark, 0, 0.62, 5.98, 0.1);
  box(root, W * 1.01, 0.46, 0.3, dark, 0, 0.66, -5.98, 0.1);
  box(root, W * 0.72, 0.36, 0.1, dark, 0, 3.12, 5.94, 0.03);
  const dest = new THREE.MeshStandardMaterial({
    color: 0x0a0d12,
    emissive: 0xf5a524,
    emissiveIntensity: 0.5,
  });
  box(root, W * 0.66, 0.24, 0.12, dest, 0, 3.12, 5.96, 0.02);

  lights(root, W / 2, 5.96, 1.04, true, 0.5, 0.24);
  lights(root, W / 2, -5.98, 1.5, false, 0.4, 0.4);
  for (const side of [-1, 1]) {
    const b = roundedBox(0.3, 0.7, 0.1, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.24), 1.6, -6.0);
    root.add(b);
  }
  // Mirrors on long stalks.
  for (const side of [-1, 1]) {
    box(root, 0.36, 0.04, 0.04, chrome, side * (W / 2 + 0.2), 2.5, 5.3, 0.02);
    box(root, 0.07, 0.34, 0.2, dark, side * (W / 2 + 0.36), 2.4, 5.3, 0.02);
  }

  // Interior: floor, ceiling, handrails and bench rows.
  const cabinMat = VEHICLE_MATERIALS.cabin();
  const leather = VEHICLE_MATERIALS.leather();
  box(root, W * 0.94, 0.1, 11.4, cabinMat, 0, floorY, 0, 0.03);
  box(root, W * 0.94, 0.08, 11.4, cabinMat, 0, roofY - 0.18, 0, 0.03);
  for (let z = -4.4; z <= 3.6; z += 1.4) {
    for (const side of [-1, 1]) {
      box(root, 0.9, 0.44, 0.44, leather, side * 0.72, floorY + 0.26, z, 0.06);
      box(root, 0.9, 0.36, 0.12, leather, side * 0.72, floorY + 0.62, z - 0.2, 0.05);
    }
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.9, 8), chrome);
    pole.position.set(0.95, floorY + 1.0, z + 0.7);
    root.add(pole);
  }

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0.92, floorY + 0.06, 4.15);
  root.add(seatAnchor);

  // Driver's wheel and dash.
  const wheel = makeSteeringWheel(0.28, dark, chrome);
  wheel.position.set(0.92, floorY + 0.78, 4.6);
  wheel.rotation.x = Math.PI * 0.3;
  root.add(wheel);
  box(root, 1.4, 0.24, 0.4, cabinMat, 0.72, floorY + 0.62, 4.92, 0.04);

  plates(root, makePlateTexture('MH 01 BUS 7070'), 6.06, -6.06, 0.7);
  const wheels = placeWheels(root, spec, { rim: VEHICLE_MATERIALS.rimDark(), widthFactor: 0.72 });

  return {
    root,
    wheels,
    doors,
    seatAnchor,
    steeringWheel: wheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Mini truck (Tata Ace class)
// ---------------------------------------------------------------------------
export function buildMiniTruck(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const cab = makePaint(0xf4f6f8, 0.3, 0.25);
  const deck = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.8, metalness: 0.2 });
  const dark = VEHICLE_MATERIALS.darkTrim();
  const glass = VEHICLE_MATERIALS.glass();
  const brakeMat = VEHICLE_MATERIALS.brake();

  const W = 1.5;
  const sillY = 0.6;
  const roofY = 1.98;

  // Chassis rails.
  for (const side of [-1, 1]) {
    box(root, 0.14, 0.2, 3.7, dark, side * 0.42, 0.5, -0.1, 0.04);
  }

  // Cab: front of the vehicle, small and tall.
  box(root, W, 0.86, 1.32, cab, 0, 1.16, 1.05, 0.1);
  box(root, W * 0.96, 0.12, 1.3, cab, 0, roofY - 0.04, 1.05, 0.06);
  box(root, W * 0.88, 0.62, 0.07, glass, 0, 1.66, 1.7, 0.02, -0.12);
  for (const side of [-1, 1]) {
    box(root, 0.06, 0.5, 0.8, glass, side * (W / 2 - 0.01), 1.68, 1.1, 0.02);
  }
  box(root, W * 0.94, 0.44, 0.07, glass, 0, 1.7, 0.42, 0.02, 0.08);
  box(root, W * 0.98, 0.34, 0.2, dark, 0, 0.62, 1.8, 0.07);
  lights(root, W / 2, 1.82, 0.92, true, 0.34, 0.16);
  lights(root, W / 2, -2.3, 0.9, false, 0.22, 0.2);
  mirrors(root, W / 2, 1.6, 1.5, dark);

  // Driver door, hinged at the front.
  const doors: DoorBuild[] = [];
  for (const side of [-1, 1]) {
    const d = makeDoor({
      surfaceX: side * (W / 2 - 0.02),
      z: 1.0,
      bottomY: sillY,
      width: 0.98,
      height: 0.98,
      thickness: 0.08,
      sign: side,
      bodyMat: cab,
      trimMat: dark,
      glassMat: glass,
      maxAngle: 0.9,
    });
    root.add(d.pivot);
    doors.push(d);
  }

  // Cargo deck with drop sides.
  box(root, W * 1.02, 0.1, 1.9, deck, 0, 1.0, -1.15, 0.03);
  box(root, 0.09, 0.62, 1.9, deck, -(W / 2 - 0.04), 1.34, -1.15, 0.03);
  box(root, 0.09, 0.62, 1.9, deck, W / 2 - 0.04, 1.34, -1.15, 0.03);
  box(root, W, 0.62, 0.09, deck, 0, 1.34, -2.08, 0.03);
  box(root, W, 0.66, 0.09, deck, 0, 1.36, -0.22, 0.03);

  for (const side of [-1, 1]) {
    const b = roundedBox(0.18, 0.2, 0.06, brakeMat, 0.02);
    b.position.set(side * (W / 2 - 0.2), 0.9, -2.34);
    root.add(b);
  }

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0.34, sillY + 0.2, 0.85);
  root.add(seatAnchor);
  const leather = VEHICLE_MATERIALS.leather();
  box(root, 0.5, 0.14, 0.46, leather, 0.34, 0.62, 0.8, 0.05);
  box(root, 0.5, 0.52, 0.12, leather, 0.34, 0.94, 0.58, 0.05);
  box(root, 0.5, 0.14, 0.46, leather, -0.34, 0.62, 0.8, 0.05);

  const wheel = makeSteeringWheel(0.2, dark, VEHICLE_MATERIALS.chrome());
  wheel.position.set(0.34, 1.06, 1.28);
  wheel.rotation.x = Math.PI * 0.32;
  root.add(wheel);

  plates(root, makePlateTexture('GJ 01 HT 2244'), 1.88, -2.38, 0.5);
  const truckHorn = new THREE.Mesh(
    new THREE.PlaneGeometry(1.42, 0.56),
    new THREE.MeshBasicMaterial({ map: makeHornOkPleaseTexture('truck') }),
  );
  truckHorn.position.set(0, 1.34, -2.14);
  truckHorn.rotation.y = Math.PI;
  root.add(truckHorn);
  const wheels = placeWheels(root, spec);

  return {
    root,
    wheels,
    doors,
    seatAnchor,
    steeringWheel: wheel,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Bulldozer â€” heavy CAT-yellow demolition machine with steel front blade
// ---------------------------------------------------------------------------
function buildBulldozer(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const yellow = makePaint(0xf59e0b, 0.25, 0.35);
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.72 });
  const bladeSteel = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.42, metalness: 0.85 });
  const chrome = VEHICLE_MATERIALS.chrome();
  const glass = VEHICLE_MATERIALS.glass();
  const dark = darkSteel;
  const brakeMat = VEHICLE_MATERIALS.brake();

  // Heavy lower chassis & track guards
  box(root, 2.25, 0.45, 4.1, darkSteel, 0, 0.75, -0.1, 0.04);
  // Engine hood (front)
  box(root, 1.55, 0.95, 2.1, yellow, 0, 1.38, 0.85, 0.08);
  // Radiator grille
  box(root, 1.38, 0.75, 0.12, dark, 0, 1.35, 1.92, 0.02);
  // Dual vertical chrome exhaust stacks
  for (const sx of [-0.52, 0.52]) {
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.1, 10), chrome);
    stack.position.set(sx, 2.25, 0.45);
    stack.castShadow = true;
    root.add(stack);
  }

  // ROPS Cab & Glass
  box(root, 1.65, 0.16, 1.55, yellow, 0, 2.72, -0.75, 0.04); // Roof
  box(root, 1.48, 0.95, 1.36, glass, 0, 2.2, -0.75, 0.04); // Glass cabin
  for (const sx of [-0.76, 0.76]) {
    for (const sz of [-1.42, -0.08]) {
      box(root, 0.12, 1.25, 0.12, darkSteel, sx, 2.1, sz, 0.02);
    }
  }
  // Amber roof beacon
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12, 0.14, 0.18, 12),
    new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0xf97316, emissiveIntensity: 2.2 }),
  );
  beacon.position.set(0, 2.88, -0.75);
  root.add(beacon);

  // Massive Front Curved Steel Dozer Blade + Hydraulic Push Arms
  const bladeGrp = new THREE.Group();
  bladeGrp.position.set(0, 0.65, 2.75);
  box(bladeGrp, 3.35, 1.05, 0.24, yellow, 0, 0, 0, 0.04);
  box(bladeGrp, 3.4, 0.22, 0.3, bladeSteel, 0, -0.44, 0.05, 0.02); // Cutting edge
  for (const sx of [-1.58, 1.58]) {
    box(bladeGrp, 0.14, 1.08, 0.52, yellow, sx, 0, -0.15, 0.02); // Side end-bits
    // Hydraulic push arm back to chassis
    box(root, 0.18, 0.2, 2.2, darkSteel, sx * 0.72, 0.68, 1.65, 0.02);
    // Hydraulic lift cylinder
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.3, 10), chrome);
    cyl.rotation.x = 0.65;
    cyl.position.set(sx * 0.45, 1.15, 2.15);
    root.add(cyl);
  }
  root.add(bladeGrp);

  // Rear counterweight & ripper shanks
  box(root, 2.0, 0.75, 0.7, darkSteel, 0, 0.95, -2.25, 0.04);
  for (const sx of [-0.65, 0, 0.65]) {
    box(root, 0.12, 0.65, 0.28, bladeSteel, sx, 0.55, -2.55, 0.02);
  }

  // Swept Flight Wings, Wingtip Beacons & Under-Wing Turbofan Pods
  const wingGlowRed = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0xef4444,
    emissiveIntensity: 2.5,
  });
  const wingGlowGreen = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x22c55e,
    emissiveIntensity: 2.5,
  });
  const thrustGlowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  for (const side of [-1, 1] as const) {
    // Main swept wing panel
    const wing = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.14, 1.45), yellow);
    wing.position.set(side * 2.75, 1.75, -0.35);
    wing.rotation.y = side * -0.18;
    wing.rotation.z = side * 0.06;
    wing.castShadow = true;
    root.add(wing);

    // Dark steel leading-edge reinforcement spar
    const spar = new THREE.Mesh(new THREE.BoxGeometry(3.32, 0.16, 0.28), darkSteel);
    spar.position.set(side * 2.75, 1.76, 0.25);
    spar.rotation.y = side * -0.18;
    spar.rotation.z = side * 0.06;
    root.add(spar);

    // Angled winglet + navigation light
    const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.75, 0.95), yellow);
    winglet.position.set(side * 4.38, 2.15, -0.65);
    winglet.rotation.z = side * -0.18;
    winglet.castShadow = true;
    root.add(winglet);

    const navLight = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 8, 8),
      side < 0 ? wingGlowRed : wingGlowGreen,
    );
    navLight.position.set(side * 4.44, 2.52, -0.65);
    root.add(navLight);

    // Under-wing jet thruster pod
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 1.45, 12), darkSteel);
    pod.rotation.x = Math.PI / 2;
    pod.position.set(side * 2.45, 1.38, -0.45);
    pod.castShadow = true;
    root.add(pod);

    const nozzleGlow = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.12, 12), thrustGlowMat);
    nozzleGlow.rotation.x = Math.PI / 2;
    nozzleGlow.position.set(side * 2.45, 1.38, -1.2);
    root.add(nozzleGlow);
  }

  // Headlamps & rear brake lamps
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xfff5dc,
    emissive: 0xfff5dc,
    emissiveIntensity: 2.4,
  });
  for (const sx of [-0.72, 0.72]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.08), lampMat);
    hl.position.set(sx, 1.75, 1.9);
    root.add(hl);
    const brk = roundedBox(0.26, 0.1, 0.08, brakeMat, 0.02);
    brk.position.set(sx, 1.2, -2.6);
    root.add(brk);
  }

  const doors: DoorBuild[] = [];
  for (const side of [-1, 1] as const) {
    const d = makeDoor({
      surfaceX: side * 0.82,
      z: -0.75,
      bottomY: 1.42,
      width: 1.0,
      height: 1.05,
      thickness: 0.06,
      sign: side,
      bodyMat: yellow,
      trimMat: darkSteel,
      glassMat: glass,
    });
    root.add(d.pivot);
    doors.push(d);
  }

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 1.65, -0.75);
  root.add(seatAnchor);

  const sw = makeSteeringWheel(0.18, darkSteel, chrome);
  sw.position.set(0, 2.1, -0.35);
  root.add(sw);

  const wheels = spec.wheels.map((w) =>
    makeWheel(w.radius, 0.44, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rimDark()),
  );

  return {
    root,
    wheels,
    doors,
    seatAnchor,
    steeringWheel: sw,
    brakeLightMat: brakeMat,
  };
}

// ---------------------------------------------------------------------------
// Supercar â€” keeps the sculpted GLB, rebuilt around the new physics
// ---------------------------------------------------------------------------
function buildSupercar(spec: VehicleSpec, color?: number): VehicleVisual {
  const root = new THREE.Group();
  const brakeMat = VEHICLE_MATERIALS.brake();
  const reverseMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: 0xffffff,
    emissiveIntensity: 0,
    roughness: 0.2,
  });
  const paint = makePaint(0xff5a00, 0.16, 0.5);

  // A placeholder shell while the sculpted model streams in. The model
  // already has its own wheels, interior and steering wheel, so nothing else
  // is generated here â€” adding our own would double every one of them.
  const placeholder = new THREE.Group();
  box(placeholder, 1.96, 0.6, 4.4, paint, 0, 0.62, 0, 0.18);
  root.add(placeholder);

  // Tail lamps, reverse lamps, exhausts and plates stay procedural so they remain dynamic.
  for (const side of [-1, 1]) {
    const b = roundedBox(0.4, 0.07, 0.07, brakeMat, 0.02);
    b.position.set(side * 0.66, 0.7, -2.25);
    root.add(b);
    const rev = roundedBox(0.16, 0.055, 0.06, reverseMat, 0.015);
    rev.position.set(side * 0.42, 0.64, -2.26);
    root.add(rev);
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.14, 10), VEHICLE_MATERIALS.chrome());
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(side * 0.34, 0.34, -2.36);
    root.add(pipe);
  }
  plates(root, makePlateTexture('MH 12 SC 2026'), 2.28, -2.3, 0.42);

  // Sit the driver where the modelled seat is. The GLB is grounded at y = 0,
  // so the physics ground sits one suspension length plus one tyre radius
  // below the chassis origin.
  const susp = spec.wheels[0].suspensionRest;
  const sagComp = Math.min(0.11, susp * 0.36);
  const groundDropY = -(susp + spec.wheels[0].radius - sagComp);

  const seatAnchor = new THREE.Object3D();
  // CarConcept.glb has a center-mounted steering column (X = 0) and low bucket seat.
  seatAnchor.position.set(0, 0.18, 0.18);
  root.add(seatAnchor);

  const visual: VehicleVisual = {
    root,
    wheels: [],
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat: brakeMat,
    reverseLightMat: reverseMat,
    groundDropY,
    wheelsAreInPlace: true,
    inPlaceWheels: [],
  };

  void loadSupercarModel().then((model) => {
    if (!model) return;
    root.remove(placeholder);
    if (color !== undefined) {
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (mat && mat.name && /color1|paint|body/i.test(mat.name) && !/glass|window|tire|wheel|interior|lamp|light/i.test(mesh.name)) {
          mesh.material = makePaint(color);
        }
      });
    }
    // Group CarConcept.glb door meshes under front-hinged pivots BEFORE adding
    // `model` to `root`, so all matrices are strictly in `root`-local space
    // regardless of where `Vehicle.group` is spawned or rotated in the world.
    model.updateMatrixWorld(true);
    const doorPivots: THREE.Group[] = [];
    for (const tag of ['DoorL', 'DoorR'] as const) {
      const rawMatches: THREE.Object3D[] = [];
      model.traverse((o) => {
        if (o.name && o.name.includes(tag)) rawMatches.push(o);
      });
      // Keep only top-most matched nodes so child meshes stay inside their door group.
      const matchSet = new Set(rawMatches);
      const matches = rawMatches.filter((m) => {
        let p = m.parent;
        while (p) {
          if (matchSet.has(p)) return false;
          p = p.parent;
        }
        return true;
      });
      if (matches.length === 0) continue;

      const doorBox = new THREE.Box3();
      for (const m of matches) {
        doorBox.expandByObject(m);
      }
      const centerX = (doorBox.min.x + doorBox.max.x) * 0.5;
      const hingeX = centerX >= 0 ? doorBox.max.x : doorBox.min.x;
      const hingeY = (doorBox.min.y + doorBox.max.y) * 0.5;
      const hingeZ = doorBox.max.z - 0.06;

      const pivot = new THREE.Group();
      pivot.position.set(hingeX, hingeY, hingeZ);
      pivot.updateMatrixWorld(true);

      for (const m of matches) {
        pivot.attach(m);
      }
      doorPivots.push(pivot);
      visual.doors.push({ pivot, sign: centerX >= 0 ? 1 : -1, maxAngle: 1.02 });
    }
    root.add(model, ...doorPivots);

    // Work out each wheel node's local spin/steer axes relative to `root`
    // (canceling out any world yaw on the spawned Vehicle.group).
    root.updateMatrixWorld(true);
    const rootWorldQ = new THREE.Quaternion();
    root.getWorldQuaternion(rootWorldQ);

    const order = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR'];
    for (let idx = 0; idx < order.length; idx++) {
      const obj = model.getObjectByName(order[idx]);
      if (!obj || !obj.parent) continue;
      const objWorldQ = new THREE.Quaternion();
      obj.getWorldQuaternion(objWorldQ);
      const rootToObj = objWorldQ.invert().multiply(rootWorldQ);

      const parentWorldQ = new THREE.Quaternion();
      obj.parent.getWorldQuaternion(parentWorldQ);
      const rootToParent = parentWorldQ.invert().multiply(rootWorldQ);

      visual.inPlaceWheels!.push({
        object: obj,
        rest: obj.quaternion.clone(),
        restPos: obj.position.clone(),
        restLen: spec.wheels[idx]?.suspensionRest ?? 0.24,
        axle: new THREE.Vector3(1, 0, 0).applyQuaternion(rootToObj).normalize(),
        up: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToObj).normalize(),
        parentUp: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToParent).normalize(),
      });
    }
  });

  return visual;
}

function buildGlbVehicle(
  spec: VehicleSpec,
  url: string,
  targetLength: number,
  wheelOrder: string[],
  seatPos: [number, number, number],
  rotateY = Math.PI,
  placeholderColor = 0xcc1111,
  isFerrari = false,
): VehicleVisual {
  const root = new THREE.Group();
  const brakeMat = VEHICLE_MATERIALS.brake();
  const reverseMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: 0xffffff,
    emissiveIntensity: 0,
    roughness: 0.2,
  });
  const paint = makePaint(placeholderColor, 0.14, 0.55);

  const placeholder = new THREE.Group();
  box(placeholder, spec.half[0] * 1.9, spec.half[1] * 1.4, spec.half[2] * 1.9, paint, 0, 0.62, 0, 0.16);
  root.add(placeholder);

  // Lightweight 12-triangle shadow-caster hull (colorWrite:false so it is
  // 100% invisible to the camera while still casting a crisp ground shadow).
  const shadowHull = new THREE.Mesh(
    new THREE.BoxGeometry(spec.half[0] * 1.15, spec.half[1] * 0.9, spec.half[2] * 1.3),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  );
  shadowHull.position.set(0, spec.half[1] * 0.72, 0);
  shadowHull.castShadow = true;
  root.add(shadowHull);

  // Dynamic rear brake & reverse LED bars
  for (const side of [-1, 1]) {
    const brk = roundedBox(0.32, 0.06, 0.06, brakeMat, 0.015);
    brk.position.set(side * 0.64, 0.72, -(spec.half[2] + 0.01));
    root.add(brk);
    const rev = roundedBox(0.14, 0.05, 0.06, reverseMat, 0.015);
    rev.position.set(side * 0.42, 0.65, -(spec.half[2] + 0.01));
    root.add(rev);
  }

  // Sharpened carbon-fiber front splitter for modern Ferrari look
  if (isFerrari) {
    const carbonMat = new THREE.MeshStandardMaterial({ color: 0x15181e, roughness: 0.35, metalness: 0.4 });
    box(root, 1.86, 0.045, 0.36, carbonMat, 0, 0.22, spec.half[2] - 0.04, 0.01);
    box(root, 1.82, 0.08, 0.22, carbonMat, 0, 0.26, -(spec.half[2] - 0.02), 0.01);
  }

  plates(root, makePlateTexture('MH 01 GT 4580'), spec.half[2] + 0.02, -(spec.half[2] + 0.02), 0.42);

  const susp = spec.wheels[0].suspensionRest;
  const sagComp = Math.min(0.11, susp * 0.36);
  const groundDropY = -(susp + spec.wheels[0].radius - sagComp);

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(seatPos[0], seatPos[1], seatPos[2]);
  root.add(seatAnchor);

  const visual: VehicleVisual = {
    root,
    wheels: [],
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat: brakeMat,
    reverseLightMat: reverseMat,
    groundDropY,
    wheelsAreInPlace: true,
    inPlaceWheels: [],
  };

  void loadNormalizedGlb(url, targetLength, rotateY).then((loaded) => {
    if (!loaded) return;
    const model = loaded.clone(true);
    if (isFerrari) {
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const m = mesh.material as THREE.MeshPhysicalMaterial;
        if (m && m.name && /body/i.test(m.name)) {
          mesh.material = new THREE.MeshPhysicalMaterial({
            color: 0xd90416,
            metalness: 0.42,
            roughness: 0.14,
            clearcoat: 1.0,
            clearcoatRoughness: 0.05,
            envMapIntensity: 1.6,
          });
        }
      });
    }
    // Compute wheel axes & seat anchor BEFORE adding `model` to `root` so all
    // matrices are strictly in `root`-local space (immune to Vehicle.group yaw).
    model.updateMatrixWorld(true);
    const rootWorldQ = new THREE.Quaternion();

    const driverSeat = model.getObjectByName('DriverSeat_Cushion') ?? model.getObjectByName('DriverSeat');
    if (driverSeat) {
      const seatBox = new THREE.Box3().setFromObject(driverSeat);
      const sc = new THREE.Vector3();
      seatBox.getCenter(sc);
      seatAnchor.position.set(sc.x, seatBox.max.y + 0.04, sc.z);
    }

    const wheelSpecs: Array<{ name: string; specIndex: number }> = wheelOrder.map((name, idx) => ({
      name,
      specIndex: idx,
    }));
    if (wheelOrder.includes('Wheel_DL')) wheelSpecs.push({ name: 'Wheel_DL2', specIndex: 2 });
    if (wheelOrder.includes('Wheel_DR')) wheelSpecs.push({ name: 'Wheel_DR2', specIndex: 4 });

    for (const entry of wheelSpecs) {
      const obj = model.getObjectByName(entry.name);
      if (!obj || !obj.parent) continue;
      const objWorldQ = new THREE.Quaternion();
      obj.getWorldQuaternion(objWorldQ);
      const rootToObj = objWorldQ.invert().multiply(rootWorldQ);

      const parentWorldQ = new THREE.Quaternion();
      obj.parent.getWorldQuaternion(parentWorldQ);
      const rootToParent = parentWorldQ.invert().multiply(rootWorldQ);

      visual.inPlaceWheels!.push({
        object: obj,
        rest: obj.quaternion.clone(),
        restPos: obj.position.clone(),
        restLen: spec.wheels[entry.specIndex]?.suspensionRest ?? 0.24,
        axle: new THREE.Vector3(1, 0, 0).applyQuaternion(rootToObj).normalize(),
        up: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToObj).normalize(),
        parentUp: new THREE.Vector3(0, 1, 0).applyQuaternion(rootToParent).normalize(),
        specIndex: entry.specIndex,
      });
    }

    root.remove(placeholder);
    root.add(model);
  });

  return visual;
}

function buildPlane(spec: VehicleSpec, color = 0xf8fafc): VehicleVisual {
  const root = new THREE.Group();
  const placeholder = new THREE.Group();
  root.add(placeholder);

  const paint = makePaint(color);
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf97316, metalness: 0.45, roughness: 0.35 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.4 });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f172a,
    metalness: 0.15,
    roughness: 0.08,
    transmission: 0.45,
    transparent: true,
    opacity: 0.85,
  });

  // Main fuselage (+Z forward)
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 6.8, 18), paint);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.position.set(0, 0.82, 0.1);
  fuselage.castShadow = true;
  placeholder.add(fuselage);

  // Nose cone
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.62, 2.2, 18), accentMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.82, 4.6);
  nose.castShadow = true;
  placeholder.add(nose);

  // Cockpit glass canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.52, 16, 12), canopyMat);
  canopy.scale.set(0.95, 0.85, 2.5);
  canopy.position.set(0, 1.32, 1.65);
  placeholder.add(canopy);

  // Swept delta main wings
  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.12, 2.1), paint);
    wing.position.set(side * 2.35, 0.72, -0.35);
    wing.rotation.y = side * -0.38;
    wing.castShadow = true;
    placeholder.add(wing);

    // Wingtip accent + nav light
    const navMat = new THREE.MeshBasicMaterial({ color: side > 0 ? 0xef4444 : 0x22c55e });
    const nav = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), navMat);
    nav.position.set(side * 4.15, 0.75, -1.05);
    placeholder.add(nav);

    // Horizontal tail stabilizer
    const hStab = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.08, 0.9), accentMat);
    hStab.position.set(side * 0.95, 0.9, -3.15);
    hStab.rotation.y = side * -0.32;
    hStab.castShadow = true;
    placeholder.add(hStab);
  }

  // Vertical tail fin
  const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.55, 1.45), accentMat);
  vTail.position.set(0, 1.72, -2.95);
  vTail.rotation.x = -0.28;
  vTail.castShadow = true;
  placeholder.add(vTail);

  // Twin jet exhaust nozzles + afterburner cones (kept on root so they animate with GLB too)
  const burnerMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.7 });
  for (const sx of [-0.34, 0.34]) {
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.65, 14), darkMat);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(sx, 0.78, -3.45);
    placeholder.add(nozzle);

    const burner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.1, 12), burnerMat);
    burner.rotation.x = -Math.PI / 2;
    burner.position.set(sx, 0.78, -4.15);
    burner.name = 'jet-afterburner';
    root.add(burner);
  }

  // Landing gear struts
  for (const w of spec.wheels) {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.65, 8), darkMat);
    strut.position.set(w.mount[0], 0.35, w.mount[2]);
    placeholder.add(strut);
  }

  // Landing headlight on nose gear
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 2.2,
  });
  const headlight = makeLamp(0.24, 0.14, 0.08, lensMat, darkMat);
  headlight.position.set(0, 0.62, 3.6);
  placeholder.add(headlight);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });
  const wheels = spec.wheels.map((w) =>
    makeWheel(w.radius, 0.24, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim()),
  );
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.88, 1.45);
  root.add(seatAnchor);

  // Stream in high-quality jet GLB (nose at -X -> +Math.PI/2 rotates nose to +Z)
  void loadNormalizedGlb('/models/jet.glb', 8.8, Math.PI / 2, true).then((loaded) => {
    if (!loaded) return;
    const model = loaded.clone(true);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    seatAnchor.position.set(0, THREE.MathUtils.lerp(box.min.y, box.max.y, 0.42), box.max.z * 0.45);
    root.remove(placeholder);
    root.add(model);
  });

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

function buildB2Bomber(spec: VehicleSpec, color = 0x1e293b): VehicleVisual {
  const root = new THREE.Group();

  const stealthMat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.25,
    roughness: 0.78,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    metalness: 0.45,
    roughness: 0.65,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x020617,
    metalness: 0.2,
    roughness: 0.08,
    transmission: 0.35,
    transparent: true,
    opacity: 0.9,
  });

  // Iconic flying-wing stealth silhouette (+Z forward via rotation.x = -PI/2, where shape Y -> -Z)
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, -4.1);
  wingShape.lineTo(6.8, 1.3);
  wingShape.lineTo(6.8, 2.35);
  wingShape.lineTo(4.1, 0.85);
  wingShape.lineTo(2.1, 2.55);
  wingShape.lineTo(0.85, 1.45);
  wingShape.lineTo(0, 2.75);
  wingShape.lineTo(-0.85, 1.45);
  wingShape.lineTo(-2.1, 2.55);
  wingShape.lineTo(-4.1, 0.85);
  wingShape.lineTo(-6.8, 2.35);
  wingShape.lineTo(-6.8, 1.3);
  wingShape.closePath();

  const wingGeo = new THREE.ExtrudeGeometry(wingShape, {
    depth: 0.26,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.12,
    bevelSegments: 2,
  });
  const wingMesh = new THREE.Mesh(wingGeo, stealthMat);
  wingMesh.rotation.x = -Math.PI / 2;
  wingMesh.position.y = 0.68;
  wingMesh.castShadow = true;
  wingMesh.receiveShadow = true;
  root.add(wingMesh);

  // Center blended fuselage spine
  const spine = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), stealthMat);
  spine.scale.set(1.25, 0.46, 3.15);
  spine.position.set(0, 0.95, 0.6);
  spine.castShadow = true;
  root.add(spine);

  // Flush tinted cockpit glass (angled stealth windscreen panels)
  for (const side of [-1, 1] as const) {
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.14, 0.95), glassMat);
    pane.position.set(side * 0.28, 1.24, 2.1);
    pane.rotation.set(0.32, side * -0.28, side * -0.14);
    root.add(pane);
  }

  // Twin dorsal engine intakes
  for (const side of [-1, 1] as const) {
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.28, 1.9), stealthMat);
    intake.position.set(side * 1.18, 1.04, 0.45);
    intake.rotation.y = side * -0.14;
    intake.castShadow = true;
    root.add(intake);

    const cavity = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.18, 0.12), darkMat);
    cavity.position.set(side * 1.05, 1.05, 1.38);
    cavity.rotation.y = side * -0.14;
    root.add(cavity);
  }

  // Wingtip navigation lights
  for (const side of [-1, 1] as const) {
    const navMat = new THREE.MeshBasicMaterial({ color: side > 0 ? 0xef4444 : 0x22c55e });
    const nav = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), navMat);
    nav.position.set(side * 6.75, 0.82, -1.7);
    root.add(nav);
  }

  // Quad rear exhaust nozzles + afterburner cones
  const burnerMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.72 });
  for (const sx of [-1.35, -0.82, 0.82, 1.35]) {
    const nozzle = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, 0.55), darkMat);
    nozzle.position.set(sx, 0.88, -1.78);
    root.add(nozzle);

    const burner = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.95, 10), burnerMat);
    burner.rotation.x = -Math.PI / 2;
    burner.position.set(sx, 0.88, -2.42);
    burner.name = 'jet-afterburner';
    root.add(burner);
  }

  // Tricycle landing gear struts
  for (const w of spec.wheels) {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.68, 8), darkMat);
    strut.position.set(w.mount[0], 0.36, w.mount[2]);
    root.add(strut);
  }

  // Nose landing headlight
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 2.2,
  });
  const headlight = makeLamp(0.24, 0.12, 0.08, lensMat, darkMat);
  headlight.position.set(0, 0.62, 3.35);
  root.add(headlight);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });
  const wheels = spec.wheels.map((w) =>
    makeWheel(w.radius, 0.26, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim()),
  );
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.96, 1.85);
  root.add(seatAnchor);

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

function buildRafale(spec: VehicleSpec, color = 0x64748b): VehicleVisual {
  const root = new THREE.Group();

  const paint = makePaint(color);
  const radomeMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.35, roughness: 0.45 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.4 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.3, roughness: 0.35 });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f172a,
    metalness: 0.15,
    roughness: 0.08,
    transmission: 0.45,
    transparent: true,
    opacity: 0.85,
  });

  // Main sculpted fuselage (+Z forward)
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.66, 6.9, 18), paint);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.position.set(0, 0.84, 0.15);
  fuselage.castShadow = true;
  root.add(fuselage);

  // Radome nose cone
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.56, 2.35, 18), radomeMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.84, 4.75);
  nose.castShadow = true;
  root.add(nose);

  // Dorsal spine
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.32, 3.6), paint);
  spine.position.set(0, 1.24, -1.15);
  spine.castShadow = true;
  root.add(spine);

  // Twin side engine nacelles + intakes
  for (const side of [-1, 1] as const) {
    const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.33, 4.4, 14), paint);
    nacelle.rotation.x = Math.PI / 2;
    nacelle.position.set(side * 0.42, 0.78, -1.15);
    nacelle.castShadow = true;
    root.add(nacelle);

    const intakeMouth = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.3, 0.12), darkMat);
    intakeMouth.position.set(side * 0.5, 0.8, 1.05);
    root.add(intakeMouth);
  }

  // Bubble glass canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.48, 16, 12), canopyMat);
  canopy.scale.set(0.88, 0.82, 2.45);
  canopy.position.set(0, 1.32, 1.75);
  root.add(canopy);

  // Swept delta main wings
  const deltaShape = new THREE.Shape();
  deltaShape.moveTo(0.55, -1.15);
  deltaShape.lineTo(4.45, 1.85);
  deltaShape.lineTo(4.45, 2.65);
  deltaShape.lineTo(0.55, 2.45);
  deltaShape.closePath();

  const deltaGeo = new THREE.ExtrudeGeometry(deltaShape, {
    depth: 0.1,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.03,
    bevelSegments: 1,
  });

  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(deltaGeo, paint);
    wing.rotation.x = -Math.PI / 2;
    if (side < 0) {
      wing.scale.x = -1;
    }
    wing.position.y = 0.76;
    wing.castShadow = true;
    wing.receiveShadow = true;
    root.add(wing);

    // Front canard foreplane
    const canard = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.06, 0.68), paint);
    canard.position.set(side * 1.02, 0.95, 1.95);
    canard.rotation.y = side * -0.45;
    canard.rotation.z = side * 0.12;
    canard.castShadow = true;
    root.add(canard);

    // Wingtip missile rail + AAM missile + nav light
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.35), darkMat);
    rail.position.set(side * 4.48, 0.81, -2.15);
    root.add(rail);

    const missile = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.65, 10), missileMat);
    missile.rotation.x = Math.PI / 2;
    missile.position.set(side * 4.48, 0.81, -2.02);
    root.add(missile);

    const navMat = new THREE.MeshBasicMaterial({ color: side > 0 ? 0xef4444 : 0x22c55e });
    const nav = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), navMat);
    nav.position.set(side * 4.48, 0.86, -1.9);
    root.add(nav);

    // Indian Air Force tricolour roundel on upper wing (saffron, white, green)
    const roundelColors = [0xff9933, 0xffffff, 0x138808];
    const roundelRadii = [0.42, 0.28, 0.14];
    for (let i = 0; i < 3; i++) {
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(roundelRadii[i], roundelRadii[i], 0.015, 20),
        new THREE.MeshStandardMaterial({ color: roundelColors[i], roughness: 0.5 }),
      );
      disc.position.set(side * 2.55, 0.89 + i * 0.004, -1.45);
      root.add(disc);
    }
  }

  // Vertical tail fin + IAF fin flash (orange / white / green)
  const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.65, 1.55), paint);
  vTail.position.set(0, 1.78, -2.95);
  vTail.rotation.x = -0.32;
  vTail.castShadow = true;
  root.add(vTail);

  const flashColors = [0xff9933, 0xffffff, 0x138808];
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 3; i++) {
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.015, 0.42, 0.22),
        new THREE.MeshStandardMaterial({ color: flashColors[i], roughness: 0.45 }),
      );
      stripe.position.set(side * 0.062, 1.9, -2.78 - i * 0.22);
      stripe.rotation.x = -0.32;
      root.add(stripe);
    }
  }

  // Twin jet exhaust nozzles + afterburner cones
  const burnerMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.72 });
  for (const sx of [-0.36, 0.36]) {
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.65, 14), darkMat);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(sx, 0.78, -3.45);
    root.add(nozzle);

    const burner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.15, 12), burnerMat);
    burner.rotation.x = -Math.PI / 2;
    burner.position.set(sx, 0.78, -4.18);
    burner.name = 'jet-afterburner';
    root.add(burner);
  }

  // Tricycle landing gear struts
  for (const w of spec.wheels) {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.65, 8), darkMat);
    strut.position.set(w.mount[0], 0.35, w.mount[2]);
    root.add(strut);
  }

  // Nose landing headlight
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 2.2,
  });
  const headlight = makeLamp(0.24, 0.14, 0.08, lensMat, darkMat);
  headlight.position.set(0, 0.62, 3.65);
  root.add(headlight);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });
  const wheels = spec.wheels.map((w) =>
    makeWheel(w.radius, 0.24, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim()),
  );
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.88, 1.65);
  root.add(seatAnchor);

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

function buildHelicopter(spec: VehicleSpec, color = 0x1e293b): VehicleVisual {
  const root = new THREE.Group();
  const placeholder = new THREE.Group();
  root.add(placeholder);

  const paint = makePaint(color);
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.5, roughness: 0.32 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.7, roughness: 0.38 });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f172a,
    metalness: 0.12,
    roughness: 0.08,
    transmission: 0.48,
    transparent: true,
    opacity: 0.84,
  });

  // Main cabin body
  const cabin = roundedBox(1.85, 1.35, 3.1, paint, 0.28);
  cabin.position.set(0, 1.05, 0.35);
  cabin.castShadow = true;
  placeholder.add(cabin);

  // Panoramic front glass canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.92, 16, 12), canopyMat);
  canopy.scale.set(0.96, 0.78, 1.25);
  canopy.position.set(0, 1.02, 1.45);
  placeholder.add(canopy);

  // Top turbine cowling
  const turbine = roundedBox(1.1, 0.55, 2.2, accentMat, 0.18);
  turbine.position.set(0, 1.88, 0.1);
  turbine.castShadow = true;
  placeholder.add(turbine);

  // Tail boom
  const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.34, 3.6, 12), paint);
  tailBoom.rotation.x = Math.PI / 2;
  tailBoom.position.set(0, 1.25, -2.85);
  tailBoom.castShadow = true;
  placeholder.add(tailBoom);

  // Tail fin
  const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.05, 0.65), accentMat);
  tailFin.position.set(0, 1.72, -4.45);
  tailFin.rotation.x = -0.3;
  placeholder.add(tailFin);

  // Horizontal stabilizer on tail
  const hTail = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.07, 0.42), accentMat);
  hTail.position.set(0, 1.25, -3.95);
  placeholder.add(hTail);

  // Tail rotor (spins around X, kept on root so it animates with GLB too)
  const tailRotor = new THREE.Group();
  tailRotor.name = 'heli-tail-rotor';
  tailRotor.position.set(0.14, 1.72, -4.45);
  const trBlade = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.05, 0.11), darkMat);
  const trBlade2 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 1.05), darkMat);
  tailRotor.add(trBlade, trBlade2);
  root.add(tailRotor);

  // Main 4-blade rotor assembly (spins around Y, kept on root so it animates with GLB too)
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.48, 10), darkMat);
  mast.position.set(0, 2.32, 0.2);
  placeholder.add(mast);

  const mainRotor = new THREE.Group();
  mainRotor.name = 'heli-main-rotor';
  mainRotor.position.set(0, 2.52, 0.2);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 12), accentMat);
  mainRotor.add(hub);
  for (let b = 0; b < 4; b++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.035, 3.8), darkMat);
    blade.rotation.y = (b * Math.PI) / 2;
    blade.position.set(Math.sin(blade.rotation.y) * 1.9, 0, Math.cos(blade.rotation.y) * 1.9);
    blade.castShadow = true;
    mainRotor.add(blade);
  }
  root.add(mainRotor);

  // Twin tubular landing skids
  for (const side of [-1, 1] as const) {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.5, 10), darkMat);
    skid.rotation.x = Math.PI / 2;
    skid.position.set(side * 0.96, 0.06, 0.2);
    placeholder.add(skid);

    for (const sz of [-0.75, 1.1]) {
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.62, 8), darkMat);
      strut.position.set(side * 0.86, 0.34, sz);
      strut.rotation.z = side * 0.24;
      placeholder.add(strut);
    }
  }

  // Searchlight / Headlight
  const heliLensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 2.4,
  });
  const headlight = makeLamp(0.32, 0.18, 0.08, heliLensMat, darkMat);
  headlight.position.set(0, 0.62, 2.15);
  placeholder.add(headlight);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });

  // Invisible wheel meshes so physics skids sit cleanly without visual tyres
  const wheels = spec.wheels.map((w) => {
    const wg = makeWheel(w.radius, 0.12, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim());
    wg.visible = false;
    return wg;
  });

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(-0.34, 0.72, 0.88);

  // Stream in high-quality Bell 206 GLB (nose at -X -> +Math.PI/2 rotates nose to +Z)
  void loadNormalizedGlb('/models/bell206.glb', 7.6, Math.PI / 2, true).then((loaded) => {
    if (!loaded) return;
    const model = loaded.clone(true);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);

    // If the GLB includes named rotor meshes, tag them; otherwise keep our spinning rotor overlay aligned
    let hasMainRotor = false;
    let hasTailRotor = false;
    model.traverse((obj) => {
      if (/main.*rotor|rotor.*main/i.test(obj.name)) {
        obj.name = 'heli-main-rotor';
        hasMainRotor = true;
      } else if (/tail.*rotor|rotor.*tail/i.test(obj.name)) {
        obj.name = 'heli-tail-rotor';
        hasTailRotor = true;
      }
    });

    if (hasMainRotor) {
      root.remove(mainRotor);
    } else {
      mainRotor.position.set(0, box.max.y + 0.04, 0.15);
    }
    if (hasTailRotor) {
      root.remove(tailRotor);
    } else {
      tailRotor.position.set(0.14, box.max.y * 0.72, box.min.z + 0.35);
    }

    seatAnchor.position.set(-0.28, box.min.y + 0.78, 0.85);
    root.remove(placeholder);
    root.add(model);
  });
  root.add(seatAnchor);

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

function buildGlbPlane(
  spec: VehicleSpec,
  glbUrl: string,
  targetLength: number,
  rotateY: number,
  color = 0xf8fafc,
): VehicleVisual {
  const root = new THREE.Group();
  const placeholder = new THREE.Group();
  root.add(placeholder);

  const paint = makePaint(color);
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.4 });
  const len = spec.half[2] * 1.6;
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, len, 14), paint);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.position.set(0, 0.85, 0);
  fuselage.castShadow = true;
  placeholder.add(fuselage);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(len * 1.15, 0.1, 1.6), paint);
  wing.position.set(0, 0.9, 0.2);
  wing.castShadow = true;
  placeholder.add(wing);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.3, 1.1), darkMat);
  tail.position.set(0, 1.5, -len * 0.44);
  placeholder.add(tail);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });
  const wheels = spec.wheels.map((w) =>
    makeWheel(w.radius, 0.22, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim()),
  );
  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(0, 0.88, 1.2);
  root.add(seatAnchor);

  void loadNormalizedGlb(glbUrl, targetLength, rotateY, true).then((loaded) => {
    if (!loaded) return;
    const model = loaded.clone(true);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    seatAnchor.position.set(0, THREE.MathUtils.lerp(box.min.y, box.max.y, 0.42), box.max.z * 0.35);
    root.remove(placeholder);
    root.add(model);
  });

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

function buildGlbHelicopter(
  spec: VehicleSpec,
  glbUrl: string,
  targetLength: number,
  rotateY: number,
  color = 0x1e293b,
  accentColor = 0xf59e0b,
): VehicleVisual {
  const root = new THREE.Group();
  const placeholder = new THREE.Group();
  root.add(placeholder);

  const paint = makePaint(color);
  const accentMat = new THREE.MeshStandardMaterial({ color: accentColor, metalness: 0.55, roughness: 0.28 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.7, roughness: 0.38 });

  const cabin = roundedBox(1.85, 1.3, 3.0, paint, 0.28);
  cabin.position.set(0, 1.05, 0.35);
  cabin.castShadow = true;
  placeholder.add(cabin);

  const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.32, 3.5, 10), paint);
  tailBoom.rotation.x = Math.PI / 2;
  tailBoom.position.set(0, 1.25, -2.8);
  tailBoom.castShadow = true;
  placeholder.add(tailBoom);

  const tailRotor = new THREE.Group();
  tailRotor.name = 'heli-tail-rotor';
  tailRotor.position.set(0.14, 1.72, -4.4);
  const trBlade = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.05, 0.11), darkMat);
  const trBlade2 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 1.05), darkMat);
  tailRotor.add(trBlade, trBlade2);
  root.add(tailRotor);

  const mainRotor = new THREE.Group();
  mainRotor.name = 'heli-main-rotor';
  mainRotor.position.set(0, 2.52, 0.2);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 12), accentMat);
  mainRotor.add(hub);
  for (let b = 0; b < 4; b++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.035, 3.8), darkMat);
    blade.rotation.y = (b * Math.PI) / 2;
    blade.position.set(Math.sin(blade.rotation.y) * 1.9, 0, Math.cos(blade.rotation.y) * 1.9);
    blade.castShadow = true;
    mainRotor.add(blade);
  }
  root.add(mainRotor);

  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.6,
  });

  const wheels = spec.wheels.map((w) => {
    const wg = makeWheel(w.radius, 0.12, VEHICLE_MATERIALS.tyre(), VEHICLE_MATERIALS.rim());
    wg.visible = false;
    return wg;
  });

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(-0.34, 0.72, 0.88);
  root.add(seatAnchor);

  void loadNormalizedGlb(glbUrl, targetLength, rotateY, true).then((loaded) => {
    if (!loaded) return;
    const model = loaded.clone(true);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);

    let hasMainRotor = false;
    let hasTailRotor = false;
    model.traverse((obj) => {
      if (/main.*rotor|rotor.*main/i.test(obj.name)) {
        obj.name = 'heli-main-rotor';
        hasMainRotor = true;
      } else if (/tail.*rotor|rotor.*tail/i.test(obj.name)) {
        obj.name = 'heli-tail-rotor';
        hasTailRotor = true;
      }
    });

    if (hasMainRotor) {
      root.remove(mainRotor);
    } else {
      mainRotor.position.set(0, box.max.y + 0.04, 0.15);
    }
    if (hasTailRotor) {
      root.remove(tailRotor);
    } else {
      tailRotor.position.set(0.14, box.max.y * 0.72, box.min.z + 0.35);
    }

    seatAnchor.position.set(-0.28, box.min.y + 0.78, 0.85);
    root.remove(placeholder);
    root.add(model);
  });

  return {
    root,
    wheels,
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat,
  };
}

export function buildVehicleVisual(
  id: string,
  spec: VehicleSpec,
  color?: number,
): VehicleVisual {
  let visual: VehicleVisual;
  switch (id) {
    case 'hatchback':
      visual = buildHatchback(spec);
      break;
    case 'sedan':
      visual = buildSedan(spec);
      break;
    case 'boxy-suv':
      visual = buildBoxySuv(spec);
      break;
    case 'premium-suv':
      visual = buildPremiumSuv(spec);
      break;
    case 'offroader':
      visual = buildOffroader(spec);
      break;
    // case 'ferrari':
    //   visual = buildGlbVehicle(
    //     spec,
    //     '/models/ferrari.glb',
    //     4.55,
    //     ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'],
    //     [-0.36, 0.22, 0.14],
    //     Math.PI,
    //     0xd90416,
    //     true,
    //   );
    //   break;
    case 'auto':
      visual = buildAuto(spec);
      break;
    case 'bus':
      visual = buildGlbVehicle(
        spec,
        '/models/volvo_style_coach_v4_lod2.glb',
        11.8,
        ['Steer_FL', 'Steer_FR', 'Wheel_DL', 'Wheel_TL', 'Wheel_DR', 'Wheel_TR'],
        [-0.42, 1.32, 4.45],
        0,
        0xdc2626,
      );
      break;
    case 'bus-v2':
      visual = buildGlbVehicle(
        spec,
        '/models/volvo_style_coach_v5_lod0.glb',
        11.8,
        ['Steer_FL', 'Steer_FR', 'Wheel_DL', 'Wheel_TL', 'Wheel_DR', 'Wheel_TR'],
        [-0.45 * VEHICLE_SIZE_K, 1.42 * VEHICLE_SIZE_K, 4.35 * VEHICLE_SIZE_K],
        0,
        0x0ea5e9,
      );
      break;
    case 'minitruck':
      visual = buildGlbVehicle(
        spec,
        '/models/CesiumMilkTruck.glb',
        4.8,
        ['Wheels', 'Wheels.001', 'Wheels', 'Wheels.001'],
        [0.42 * VEHICLE_SIZE_K, 0.92 * VEHICLE_SIZE_K, 1.35 * VEHICLE_SIZE_K],
        -Math.PI / 2,
        0xe2e8f0,
      );
      break;
    case 'supercar':
      visual = buildSupercar(spec, color);
      break;
    case 'bulldozer': {
      const entry = (carsManifest as Record<string, GlbCarEntry>)['bulldozer'];
      visual = entry ? buildGlbJet(spec, entry, false, 1.0) : buildBulldozer(spec);
      break;
    }
    case 'plane':
      visual = buildPlane(spec, color);
      break;
    case 'rafale': {
      const entry = (carsManifest as Record<string, GlbCarEntry>)['rafale'];
      visual = entry ? buildGlbJet(spec, entry, true, 1.34, Math.PI) : buildRafale(spec, color);
      break;
    }
    case 'b2-bomber': {
      const entry = (carsManifest as Record<string, GlbCarEntry>)['b2-bomber'];
      visual = entry ? buildGlbJet(spec, entry, false, 1.65) : buildB2Bomber(spec, color);
      break;
    }
    case 'c17-globemaster':
      visual = buildC17Globemaster(spec);
      break;
    case 'helicopter':
      visual = buildHelicopter(spec, color);
      break;
    case 'c172':
      visual = buildGlbPlane(spec, '/models/c172.glb', 8.2, Math.PI / 2, color ?? 0x38bdf8);
      break;
    case 'citation':
      visual = buildGlbPlane(spec, '/models/citation2.glb', 11.2, Math.PI / 2, color ?? 0xf8fafc);
      break;
    case 'chopper-rudra':
      visual = buildGlbHelicopter(spec, '/models/helicopter2.glb', 9.2, 0, color ?? 0x334155);
      break;
    case 'chopper-vip':
      visual = buildGlbHelicopter(
        spec,
        '/models/bell206.glb',
        7.6,
        Math.PI / 2,
        color ?? 0xfef3c7,
        0xd97706,
      );
      break;
    default:
      if (GLB_CAR_IDS.has(id)) {
        const entry = (carsManifest as Record<string, GlbCarEntry>)[id];
        if (entry) {
          visual = buildGlbCar(spec, entry);
          break;
        }
        console.warn(`[vehicles] missing manifest entry for "${id}" — falling back to sedan`);
      }
      visual = buildSedan(spec);
  }

  if (
    color !== undefined &&
    id !== 'supercar' &&
    id !== 'auto' &&
    id !== 'bus' &&
    !spec.flightMode &&
    !GLB_CAR_IDS.has(id)
  ) {
    visual.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshPhysicalMaterial;
      if (mat && mat.clearcoat !== undefined && mat.clearcoat > 0) {
        mesh.material = makePaint(color);
      }
    });
  }

  // Generated bodies are authored with the wheel centre at y = 0, so drop
  // them by one suspension length to meet the physics ground plane.
  if (visual.groundDropY === undefined) {
    visual.groundDropY = -spec.wheels[0].suspensionRest;
  }
  if (visual.wheelsAreInPlace === undefined) {
    visual.wheelsAreInPlace = false;
  }
  return visual;
}

/**
 * Boeing C-17 Globemaster III (real 53m L x 51.75m W x 16.8m H) loaded from
 * optimized `public/models/c17_globemaster.glb`, using its own `backdoor_16`
 * ramp node grounded cleanly on y = 0.
 */
function buildC17Globemaster(spec: VehicleSpec): VehicleVisual {
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.55, metalness: 0.25 });
  const brakeMat = VEHICLE_MATERIALS.brake();

  // Lightweight placeholder shell while c17_globemaster.glb streams in
  const placeholder = new THREE.Group();
  box(placeholder, 5.0, 4.2, 34.0, bodyMat, 0, 2.5, 0);
  root.add(placeholder);

  const cargoRampPivot = new THREE.Group();
  cargoRampPivot.rotation.x = 0.34; // starts open
  root.add(cargoRampPivot);

  const seatAnchor = new THREE.Object3D();
  seatAnchor.position.set(-0.7 * VEHICLE_SIZE_K, 3.2 * VEHICLE_SIZE_K, 18.0 * VEHICLE_SIZE_K);
  root.add(seatAnchor);

  const draco = new DRACOLoader();
  draco.setDecoderPath('/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);
  void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/c17_globemaster.glb`)
    .then((gltf) => {
      const model = gltf.scene.clone(true);
      model.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = false;
        m.receiveShadow = true;
        const mat = m.material as THREE.MeshStandardMaterial;
        if (mat && typeof mat.roughness === 'number') {
          mat.roughness = Math.max(0.1, mat.roughness);
        }
      });
      const rawBox = new THREE.Box3().setFromObject(model);
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const maxHoriz = Math.max(rawSize.x, rawSize.z, 0.001);
      // Scale to real-world 53m C-17 Globemaster III length
      const fitScale = (53 * VEHICLE_SIZE_K) / maxHoriz;
      model.scale.setScalar(fitScale);
      model.updateMatrixWorld(true);
      const fittedBox = new THREE.Box3().setFromObject(model);
      const center = fittedBox.getCenter(new THREE.Vector3());
      // Seat landing gear flush on ground (y = 0 in root local space)
      model.position.set(-center.x, -fittedBox.min.y - 0.12, -center.z);
      model.updateMatrixWorld(true);

      // Attach C-17's own `backdoor_16` node onto `cargoRampPivot` at its hinge
      const backdoor = model.getObjectByName('backdoor_16');
      if (backdoor) {
        const dBox = new THREE.Box3().setFromObject(backdoor);
        const dCenter = dBox.getCenter(new THREE.Vector3());
        cargoRampPivot.position.set(dCenter.x, dBox.min.y + 0.05, dBox.max.z);
        cargoRampPivot.updateMatrixWorld(true);
        cargoRampPivot.attach(backdoor);
      }

      root.remove(placeholder);
      root.add(model);
    })
    .catch((err: unknown) => {
      console.warn('[vehicles] c17_globemaster.glb failed to load:', err);
    });

  return {
    root,
    wheels: [],
    doors: [],
    seatAnchor,
    steeringWheel: null,
    brakeLightMat: brakeMat,
    groundDropY: -(spec.wheels[0].suspensionRest + spec.wheels[0].radius),
    wheelsAreInPlace: true,
    inPlaceWheels: [],
    cargoRampPivot,
  };
}
