import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadGltfWithCache } from '../entities/vehicle/VehicleBuilders';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PhysicsWorld } from '../physics/PhysicsWorld';

/**
 * Merges static meshes sharing the same material & shadow flags under `root`,
 * skipping `InstancedMesh`, `Points`, and any object in `skipSet` (plus its descendants).
 * Also disables `castShadow` on distant (>160m) or tiny decorative meshes for a fast shadow pass.
 */
function mergeStaticMeshesByMaterial(root: THREE.Object3D, skipSet?: Set<THREE.Object3D>): void {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();
  const worldPos = new THREE.Vector3();
  const bbox = new THREE.Box3();
  const size = new THREE.Vector3();

  type Bucket = {
    mat: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    items: Array<{ mesh: THREE.Mesh; geo: THREE.BufferGeometry }>;
  };

  const buckets = new Map<THREE.Material, Map<string, Bucket>>();

  const isSkipped = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (skipSet?.has(cur)) return true;
      if (cur === root) break;
      cur = cur.parent;
    }
    return false;
  };

  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh || obj instanceof THREE.Points) return;
    if (!(obj instanceof THREE.Mesh)) return;
    if (isSkipped(obj)) return;
    if (Array.isArray(obj.material)) return;
    if (!obj.geometry || !obj.geometry.getAttribute('position')) return;

    // Shadow optimization: disable castShadow on distant (>160m) or tiny decorative trims
    if (obj.castShadow) {
      obj.getWorldPosition(worldPos);
      if (Math.hypot(worldPos.x, worldPos.z) > 160) {
        obj.castShadow = false;
      } else {
        obj.geometry.computeBoundingBox();
        if (obj.geometry.boundingBox) {
          bbox.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
          bbox.getSize(size);
          if (Math.max(size.x, size.y, size.z) < 0.85) {
            obj.castShadow = false;
          }
        }
      }
    }

    let geo: THREE.BufferGeometry;
    try {
      geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
      relMatrix.multiplyMatrices(invRoot, obj.matrixWorld);
      geo.applyMatrix4(relMatrix);
      geo.clearGroups();

      const posAttr = geo.getAttribute('position');
      if (!posAttr) {
        geo.dispose();
        return;
      }
      if (!geo.getAttribute('normal')) {
        geo.computeVertexNormals();
      }
      if (!geo.getAttribute('uv')) {
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 2), 2));
      }
      for (const attrName of Object.keys(geo.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          geo.deleteAttribute(attrName);
        }
      }
    } catch {
      return;
    }

    const mat = obj.material;
    let matBuckets = buckets.get(mat);
    if (!matBuckets) {
      matBuckets = new Map();
      buckets.set(mat, matBuckets);
    }
    const key = `${obj.castShadow ? 1 : 0}_${obj.receiveShadow ? 1 : 0}`;
    let bucket = matBuckets.get(key);
    if (!bucket) {
      bucket = {
        mat,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        items: [],
      };
      matBuckets.set(key, bucket);
    }
    bucket.items.push({ mesh: obj, geo });
  });

  for (const matBuckets of buckets.values()) {
    for (const bucket of matBuckets.values()) {
      if (bucket.items.length < 2) {
        for (const item of bucket.items) item.geo.dispose();
        continue;
      }
      try {
        const merged = mergeGeometries(
          bucket.items.map((i) => i.geo),
          false,
        );
        if (merged) {
          const mergedMesh = new THREE.Mesh(merged, bucket.mat);
          mergedMesh.castShadow = bucket.castShadow;
          mergedMesh.receiveShadow = bucket.receiveShadow;
          root.add(mergedMesh);
          for (const item of bucket.items) {
            item.mesh.parent?.remove(item.mesh);
          }
        }
      } catch {
        // Keep original meshes if merging fails
      } finally {
        for (const item of bucket.items) item.geo.dispose();
      }
    }
  }
}

export interface DestructibleStructure {
  id: string;
  name: string;
  mesh: THREE.Object3D;
  bodies: RAPIER.RigidBody[];
  cx: number;
  cz: number;
  radius: number;
  color: number;
  destroyed: boolean;
}
import {
  makeAsphaltMaps,
  makeGrassMaps,
  makeJunctionMaps,
  makeSandMaps,
  surfaceMaterial,
  type SurfaceMaps,
} from './RoadTextures';
import { wetTag } from './WetSurfaces';

export const WORLD_HALF_SIZE = 440;

/**
 * Top of the Rajasthan desert-road decks. Kept low (0.045m, flush with the
 * city road network) so vehicles never hit a vertical step/invisible wall when
 * driving onto or off any desert boulevard or highway.
 */
const DESERT_ROAD_Y = 0.045;

function makeNoiseBumpTexture(size = 256, contrast = 40): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + Math.floor((Math.random() - 0.5) * contrast);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeMarbleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f3efe6';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle marble veining
  ctx.strokeStyle = 'rgba(195, 188, 175, 0.38)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 18; i++) {
    ctx.beginPath();
    let x = Math.random() * 512;
    let y = Math.random() * 512;
    ctx.moveTo(x, y);
    for (let s = 0; s < 6; s++) {
      x += (Math.random() - 0.5) * 60;
      y += (Math.random() - 0.5) * 60;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Tile grid
  ctx.strokeStyle = 'rgba(175, 165, 150, 0.45)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 512; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeIndianHouseFacade(baseColor: string, trimColor: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle lime-plaster texture
  for (let i = 0; i < 3200; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.04)';
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 4, 4);
  }

  // Decorative band
  ctx.fillStyle = trimColor;
  ctx.fillRect(0, 480, 512, 32);
  ctx.fillRect(0, 0, 512, 18);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeTerracottaTileTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#a84226';
  ctx.fillRect(0, 0, 256, 256);

  // Mangalore clay tile rows and curved ridges
  for (let y = 0; y < 256; y += 32) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, y, 256, 4);
    for (let x = 0; x < 256; x += 32) {
      const shade = ((x + y) / 32) % 2 === 0 ? 'rgba(255,180,140,0.08)' : 'rgba(0,0,0,0.08)';
      ctx.fillStyle = shade;
      ctx.fillRect(x + 2, y + 4, 28, 26);
      ctx.fillStyle = 'rgba(40,12,5,0.28)';
      ctx.fillRect(x, y + 4, 3, 28);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeJaaliTexture(color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 256, 256);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 256, 256);

  // Perforated geometric diamond/lattice cutouts
  ctx.globalCompositeOperation = 'destination-out';
  const step = 32;
  for (let y = 16; y < 256; y += step) {
    for (let x = 16; x < 256; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, y - 10);
      ctx.lineTo(x + 10, y);
      ctx.lineTo(x, y + 10);
      ctx.lineTo(x - 10, y);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeIndianFloorTileTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#dfd3be';
  ctx.fillRect(0, 0, 256, 256);

  const tile = 64;
  for (let y = 0; y < 256; y += tile) {
    for (let x = 0; x < 256; x += tile) {
      ctx.strokeStyle = '#9c8b75';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, tile, tile);
      // Subtle Athangudi-inspired diamond motif
      ctx.fillStyle = ((x + y) / tile) % 2 === 0 ? '#c97b5d' : '#5f7d76';
      ctx.beginPath();
      ctx.moveTo(x + tile / 2, y + 14);
      ctx.lineTo(x + tile - 14, y + tile / 2);
      ctx.lineTo(x + tile / 2, y + tile - 14);
      ctx.lineTo(x + 14, y + tile / 2);
      ctx.closePath();
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class IndiaWorld {
  public readonly group = new THREE.Group();
  public readonly destructibles: DestructibleStructure[] = [];
  public readonly ramMandirBounds = { cx: -54, cz: -64, radius: 40 };
  public readonly yasMarinaGroup = new THREE.Group();
  private physics: PhysicsWorld;
  private stoneBump = makeNoiseBumpTexture(256, 30);
  private asphaltMaps: SurfaceMaps = makeAsphaltMaps();
  private grassMaps: SurfaceMaps = makeGrassMaps();
  private junctionMaps: SurfaceMaps = makeJunctionMaps();
  private sandMaps: SurfaceMaps = makeSandMaps();
  /** Raised desert road segments, recorded by addRoad for the embankment pass. */
  private desertRoadSegs: Array<{ cx: number; cz: number; w: number; len: number; rotY: number }> = [];
  private lampBulbMat = new THREE.MeshStandardMaterial({
    color: 0xfff0b3,
    emissive: 0xffd570,
    emissiveIntensity: 0.4,
    roughness: 0.3,
  });

  constructor(physics: PhysicsWorld) {
    this.physics = physics;
    this.stoneBump.repeat.set(4, 4);

    this.buildGroundAndRoads();
    this.buildYasMarinaCircuit();
    this.build3DRoadDetailsAndRoundabout();
    this.buildTajMahal();
    this.buildRamMandir();
    this.buildHelipad();
    this.buildExpandedCityAndRooftopHelipad();
    this.buildTajHotel();
    this.buildTwinTowers();
    this.buildIndianNeighborhood();
    this.buildTreesAndLamps();
    this.buildRajasthanTharDesert();
    this.buildHawaMahal();
    this.buildNewLandmarks();
    this.buildCricketStadium();
    this.buildCharminarChowk();
    this.build3DGrassTufts();
    this.buildBoundaryWalls();

    // Merge static meshes inside each destructible structure, then merge the rest of the static world
    for (const d of this.destructibles) {
      mergeStaticMeshesByMaterial(d.mesh);
    }
    mergeStaticMeshesByMaterial(this.group, new Set(this.destructibles.map((d) => d.mesh)));
  }

  public destroyStructure(id: string): DestructibleStructure | null {
    const d = this.destructibles.find((item) => item.id === id);
    if (!d || d.destroyed) return null;
    d.destroyed = true;
    d.mesh.visible = false;
    for (const body of d.bodies) {
      try {
        this.physics.world.removeRigidBody(body);
      } catch {
        // Already removed
      }
    }
    return d;
  }

  private buildGroundAndRoads(): void {
    // ---- Ground ----------------------------------------------------------
    // One plane carrying a full PBR grass set: albedo, normal and roughness.
    const groundSize = WORLD_HALF_SIZE * 2 + 80;
    const groundMat = surfaceMaterial(this.grassMaps, {
      repeatX: groundSize / 14,
      repeatY: groundSize / 14,
      roughness: 1,
      envMapIntensity: 0.65,
      normalScale: 0.9,
      wet: 'grass',
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.group.add(ground);

    // ---- Roads -----------------------------------------------------------
    // Every road sits at one elevation and butts up against its neighbour
    // instead of overlapping it. The old network layered three different
    // heights on top of each other, which is what produced the seams and
    // the shimmering along the joins.
    const ROAD_Y = 0.045;
    const TILE = 16; // metres of road covered by one texture tile

    const addRoad = (
      cx: number,
      cz: number,
      width: number,
      length: number,
      rotY: number,
      raised = false,
    ) => {
      if (!raised) {
        width = width >= 14 ? Math.min(18, width + 3) : Math.min(16, width + 2);
      }
      const mat = surfaceMaterial(this.asphaltMaps, {
        repeatX: 1,
        repeatY: Math.max(1, length / TILE),
        roughness: 1,
        envMapIntensity: 0.45,
        normalScale: 1.1,
        wet: 'road',
      });
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -2;
      mat.polygonOffsetUnits = -2;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = rotY;
      mesh.position.set(cx, raised ? DESERT_ROAD_Y + 0.004 : ROAD_Y, cz);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      if (raised) {
        this.desertRoadSegs.push({ cx, cz, w: width, len: length, rotY });
      }
    };

    // Main east-west avenue, split at x = 0 junction so zero planes overlap.
    addRoad(-63.5, 14, 14, 113, Math.PI / 2);
    addRoad(41, 14, 14, 68, Math.PI / 2);
    // East avenue extension leading through the East gateway onto the 2 km Airport Runway!
    addRoad(106.5, 14, 14, 36, Math.PI / 2);
    // North-south avenue, split cleanly between z=14 and z=96 junctions.
    addRoad(0, 55.25, 14, 68.5, 0);
    addRoad(0, 114.5, 14, 24, 0);
    // Perimeter roads, spanning between the connector roads.
    addRoad(-41, -104, 13, 68.5, Math.PI / 2);
    addRoad(41, -104, 13, 68.5, Math.PI / 2);
    addRoad(-41, 96, 13, 68.5, Math.PI / 2);
    addRoad(41, 96, 13, 68.5, Math.PI / 2);
    // Connectors, split either side of every crossing.
    for (const cx of [-82, 82]) {
      addRoad(cx, -45.25, 13, 104.5, 0);
      addRoad(cx, 55.25, 13, 68.5, 0);
      addRoad(cx, -113.75, 13, 6.5, 0);
      addRoad(cx, 109.75, 13, 14.5, 0);
    }

    // ---- Outer Ring Expressway / Highway Loop (±180m perimeter) ----------
    // North Outer Ring (z = -180, width 16)
    addRoad(-90, -180, 16, 164, Math.PI / 2);
    addRoad(90, -180, 16, 164, Math.PI / 2);
    // South Outer Ring (z = +180, width 16, split cleanly around x = 135 Airport Runway)
    addRoad(-90, 180, 16, 164, Math.PI / 2);
    addRoad(66, 180, 16, 116, Math.PI / 2);
    addRoad(159, 180, 16, 26, Math.PI / 2);
    // West & East Outer Ring (x = ±180, width 16)
    for (const ox of [-180, 180]) {
      addRoad(ox, -83, 16, 178, 0);
      addRoad(ox, 97, 16, 150, 0);
    }
    // Radial Connector Avenues joining inner city avenues to the Outer Ring Expressway
    addRoad(0, -141.25, 14, 61.5, 0); // North Avenue (z = -172..-110.5)
    addRoad(0, 149.25, 14, 45.5, 0); // South Avenue (z = 126.5..172)
    addRoad(-146, 14, 14, 52, Math.PI / 2); // West Avenue (x = -172..-120)
    addRoad(159, 14, 14, 26, Math.PI / 2); // East Avenue (x = 146..172, east of Runway)

    // ---- Heritage Outer Ring Road (±360m perimeter, clear of Airport Runway & Marine Drive) ----
    // North Heritage Outer Ring (z = -360, width 16)
    addRoad(-180, -360, 16, 344, Math.PI / 2);
    addRoad(180, -360, 16, 344, Math.PI / 2);
    // South Heritage Outer Ring (z = +360, width 16, split cleanly around x = 135 Airport Runway)
    addRoad(-180, 360, 16, 344, Math.PI / 2);
    addRoad(64, 360, 16, 112, Math.PI / 2);
    addRoad(251, 360, 16, 202, Math.PI / 2);
    // West & East Heritage Outer Ring (x = ±360, width 16, west of Marine Drive Sea at x = -246..-198)
    for (const hx of [-360, 360]) {
      addRoad(hx, -172.5, 16, 359, 0);
      addRoad(hx, 186.5, 16, 331, 0);
    }
    // Outer Radial Connectors joining ±180m Expressway to ±360m Heritage Ring.
    // Split around every raised crossing so no two road planes share a
    // height in the same footprint (the crossing road's plane covers the gap).
    addRoad(0, -329.5, 14, 45, 0, true); // North Outer Radial (z = -352..-307)
    addRoad(0, -240.5, 14, 109, 0, true); // North Outer Radial (z = -293..-188)
    addRoad(0, 240.5, 14, 105, 0, true); // South Outer Radial (z = 188..293)
    addRoad(0, 329.5, 14, 45, 0, true); // South Outer Radial (z = 307..352)
    addRoad(0, -455, 18, 190, 0); // North Gateway Highway -> Yas Marina F1 Circuit (z = -550..-360)
    addRoad(270, 14, 14, 164, Math.PI / 2, true); // East Desert Boulevard (x = 188..352)
    addRoad(404, 14, 14, 72, Math.PI / 2); // East Gateway Extension (x = 368..440)
    // POI Boulevard Spurs connecting Hawa Mahal (-260,-260), Charminar (260,-240), and Cricket Stadium (265,250)
    addRoad(-270, -236, 13, 164, Math.PI / 2, true); // Hawa Mahal Boulevard (x = -352..-188)
    addRoad(-260, -208.75, 13, 41.5, 0, true); // Hawa Mahal North-South Link (z = -229.5..-188)
    addRoad(270, -215, 13, 164, Math.PI / 2, true); // Charminar Boulevard (x = 188..352)
    addRoad(260, -201.5, 13, 14, 0, true); // Charminar Spur
    addRoad(270, 202, 13, 164, Math.PI / 2, true); // Cricket Stadium North Plaza Boulevard (x = 188..352)

    // ---- Rajasthan Thar Desert road network -------------------------------
    // Four highways crossing the sand patches, edge-matched to the ring
    // roads so no asphalt overlaps another plane. All desert-network roads
    // ride the raised embankment (DESERT_ROAD_Y) built in the desert pass.
    addRoad(0, -300, 14, 700, Math.PI / 2, true); // Thar Desert Highway (E-W, z=-300)
    addRoad(-115, 300, 14, 470, Math.PI / 2, true); // South Desert Highway (E-W, z=300)
    // Desert links split around the Thar Highway and the POI boulevards.
    addRoad(-240, -329.5, 12, 45, 0, true); // West Desert Link (z = -352..-307)
    addRoad(-240, -267.75, 12, 50.5, 0, true); // West Desert Link (z = -293..-242.5)
    addRoad(-240, -208.75, 12, 41.5, 0, true); // West Desert Link (z = -229.5..-188)
    addRoad(240, -329.5, 12, 45, 0, true); // East Desert Link (z = -352..-307)
    addRoad(240, -257.25, 12, 71.5, 0, true); // East Desert Link (z = -293..-221.5)
    addRoad(240, -198.25, 12, 13.5, 0, true); // East Desert Link (z = -208.5..-188)

    // Junction pads with zebra crossings, lifted slightly so they never Z-fight.
    const junctionMat = surfaceMaterial(this.junctionMaps, {
      repeatX: 1,
      repeatY: 1,
      roughness: 1,
      envMapIntensity: 0.45,
      normalScale: 1.0,
      wet: 'road',
    });
    junctionMat.polygonOffset = true;
    junctionMat.polygonOffsetFactor = -2;
    const junctions: Array<[number, number, number, number]> = [
      [0, 14, 14.2, 14.2],
      [0, 96, 14.2, 13.2],
      [0, -104, 14.2, 13.2],
      [-82, 14, 13.2, 14.2],
      [82, 14, 13.2, 14.2],
      [-82, 96, 13.2, 13.2],
      [82, 96, 13.2, 13.2],
      [-82, -104, 13.2, 13.2],
      [82, -104, 13.2, 13.2],
      // Outer Ring Expressway junctions (±180m)
      [-180, -180, 16.2, 16.2],
      [0, -180, 14.2, 16.2],
      [180, -180, 16.2, 16.2],
      [-180, 14, 16.2, 14.2],
      [180, 14, 16.2, 14.2],
      [-180, 180, 16.2, 16.2],
      [0, 180, 14.2, 16.2],
      [180, 180, 16.2, 16.2],
      // Heritage Outer Ring junctions (±360m)
      [-360, -360, 16.2, 16.2],
      [0, -360, 14.2, 16.2],
      [360, -360, 16.2, 16.2],
      [-360, 14, 16.2, 14.2],
      [360, 14, 16.2, 14.2],
      [-360, 360, 16.2, 16.2],
      [0, 360, 14.2, 16.2],
      [360, 360, 16.2, 16.2],
      // POI Boulevard junctions
      [-360, -236, 16.2, 13.2],
      [-260, -236, 13.2, 13.2],
      [-180, -236, 16.2, 13.2],
      [-260, -180, 13.2, 16.2],
      [180, -215, 16.2, 13.2],
      [360, -215, 16.2, 13.2],
      [180, 202, 16.2, 13.2],
      [360, 202, 16.2, 13.2],
    ];
    for (const [jx, jz, jw, jd] of junctions) {
      const pad = new THREE.Mesh(new THREE.PlaneGeometry(jw, jd), junctionMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(jx, ROAD_Y + 0.014, jz);
      pad.receiveShadow = true;
      this.group.add(pad);
    }

    // Indian Cat-Eye Road Reflectors (beveled aluminum housing + glowing amber/red/white studs)
    const housingGeo = new THREE.BoxGeometry(0.24, 0.026, 0.24);
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.75,
      roughness: 0.28,
    });
    const studGeo = new THREE.BoxGeometry(0.16, 0.036, 0.09);
    const amberMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0xf87171 });

    const centerPositions: Array<[number, number, number]> = [];
    const edgePositions: Array<[number, number, number]> = [];

    // East-West Rajpath / Janpath Avenue (z = 14)
    for (let x = -74; x <= 74; x += 8) {
      if (Math.abs(x) < 9) continue;
      centerPositions.push([x, 14, Math.PI / 2]);
      edgePositions.push([x, 14 - 5.9, Math.PI / 2], [x, 14 + 5.9, Math.PI / 2]);
    }
    // North-South Avenue (x = 0)
    for (let z = 24; z <= 86; z += 8) {
      if (Math.abs(z - 52) < 6) continue;
      centerPositions.push([0, z, 0]);
      edgePositions.push([-5.9, z, 0], [5.9, z, 0]);
    }
    // 2 km Airport Runway / Speed Track (x = 115, z = 0..1760)
    for (let z = 10; z <= 1760; z += 18) {
      centerPositions.push([115, z, 0]);
      edgePositions.push([115 - 8.5, z, 0], [115 + 8.5, z, 0]);
    }
    // Outer Ring Expressway cat-eye reflectors (±180m)
    for (let x = -164; x <= 164; x += 14) {
      if (Math.abs(x) < 12) continue;
      centerPositions.push([x, -180, Math.PI / 2]);
      edgePositions.push([x, -180 - 6.8, Math.PI / 2], [x, -180 + 6.8, Math.PI / 2]);
      if (x < 118 || x > 152) {
        centerPositions.push([x, 180, Math.PI / 2]);
        edgePositions.push([x, 180 - 6.8, Math.PI / 2], [x, 180 + 6.8, Math.PI / 2]);
      }
    }
    for (let z = -164; z <= 164; z += 14) {
      if (Math.abs(z - 14) < 12) continue;
      centerPositions.push([-180, z, 0], [180, z, 0]);
      edgePositions.push([-180 - 6.8, z, 0], [-180 + 6.8, z, 0], [180 - 6.8, z, 0], [180 + 6.8, z, 0]);
    }

    const totalStuds = centerPositions.length + edgePositions.length;
    const housings = new THREE.InstancedMesh(housingGeo, housingMat, totalStuds);
    const centerStuds = new THREE.InstancedMesh(studGeo, amberMat, centerPositions.length);
    const edgeStuds = new THREE.InstancedMesh(studGeo, edgeMat, edgePositions.length);
    const sDummy = new THREE.Object3D();

    centerPositions.forEach(([sx, sz, rotY], idx) => {
      sDummy.position.set(sx, ROAD_Y + 0.013, sz);
      sDummy.rotation.set(0, rotY, 0);
      sDummy.updateMatrix();
      housings.setMatrixAt(idx, sDummy.matrix);
      sDummy.position.set(sx, ROAD_Y + 0.02, sz);
      sDummy.updateMatrix();
      centerStuds.setMatrixAt(idx, sDummy.matrix);
    });
    edgePositions.forEach(([sx, sz, rotY], idx) => {
      const hIdx = centerPositions.length + idx;
      sDummy.position.set(sx, ROAD_Y + 0.013, sz);
      sDummy.rotation.set(0, rotY, 0);
      sDummy.updateMatrix();
      housings.setMatrixAt(hIdx, sDummy.matrix);
      sDummy.position.set(sx, ROAD_Y + 0.02, sz);
      sDummy.updateMatrix();
      edgeStuds.setMatrixAt(idx, sDummy.matrix);
    });
    this.group.add(housings, centerStuds, edgeStuds);

    // ---- Potholes: broken, sunken asphalt along the Rajasthan desert roads
    // Deterministic scatter (LCG) so every client/world build matches. Visual
    // decals only — they ride just above the road plane (polygon-offset so they
    // never z-fight) and merge into a single draw call.
    const potholeMat = new THREE.MeshStandardMaterial({
      color: 0x17130f,
      roughness: 0.96,
      metalness: 0,
    });
    potholeMat.polygonOffset = true;
    potholeMat.polygonOffsetFactor = -2;
    potholeMat.polygonOffsetUnits = -2;
    const potholeGeo = new THREE.CircleGeometry(1, 14);
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    // [axis, fixedCoord, from, to, raised] corridors: axis 'x' = road runs E-W at z=fixed
    const potholeCorridors: Array<['x' | 'z', number, number, number, boolean]> = [
      ['x', -300, -335, 335, true], // Thar Desert Highway
      ['x', 300, -335, 115, true], // South Desert Highway
      ['z', -240, -340, -196, true], // West Desert Link
      ['z', 240, -340, -196, true], // East Desert Link
      ['x', -180, -165, -20, false], // North Outer Ring (desert stretch)
      ['x', -360, -300, -60, false], // Heritage Ring (Rajasthan stretch)
    ];
    for (const [axis, fixed, from, to, raised] of potholeCorridors) {
      const count = 4 + Math.floor(rand() * 4);
      // Raised decks carry the decal just above their own plane, not ROAD_Y.
      const y = raised ? DESERT_ROAD_Y + 0.008 : ROAD_Y + 0.004;
      for (let i = 0; i < count; i++) {
        const along = from + rand() * (to - from);
        const lateral = (rand() - 0.5) * 7.5;
        const px = axis === 'x' ? along : fixed + lateral;
        const pz = axis === 'x' ? fixed + lateral : along;
        const r = 0.45 + rand() * 0.75;
        const hole = new THREE.Mesh(potholeGeo, potholeMat);
        hole.rotation.x = -Math.PI / 2;
        hole.rotation.z = rand() * Math.PI * 2;
        hole.position.set(px, y, pz);
        hole.scale.set(r * (1.1 + rand() * 0.5), r, 1);
        this.group.add(hole);
      }
    }
  }

  private build3DRoadDetailsAndRoundabout(): void {
    const curbLightMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xd6d2c8, roughness: 0.85 }), 'stone');
    const curbDarkMat = wetTag(new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.85 }), 'stone');
    const yellowMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.7 }), 'paint');
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.8, roughness: 0.3 });
    const roofGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x1d4ed8,
      transparent: true,
      opacity: 0.65,
      roughness: 0.15,
    });
    const teakMat = new THREE.MeshStandardMaterial({ color: 0x6b3e21, roughness: 0.75 });
    const sandstoneMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xc27b52, roughness: 0.82 }),
      'stone',
    );

    // 1. Real 3D Raised Sidewalk Curbs along Main East-West & North-South Avenues (Indian Black/Yellow stripes)
    const curbSegments: Array<[number, number, number, number]> = [
      [-46, 6.8, 60, 0.45],
      [46, 6.8, 60, 0.45],
      [-46, 21.2, 60, 0.45],
      [46, 21.2, 60, 0.45],
      [-7.2, 34, 0.45, 22],
      [7.2, 34, 0.45, 22],
      [-7.2, 74, 0.45, 28],
      [7.2, 74, 0.45, 28],
    ];
    for (const [cx, cz, cw, cd] of curbSegments) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.16, cd), curbLightMat);
      curb.position.set(cx, 0.08, cz);
      curb.castShadow = true;
      curb.receiveShadow = true;
      this.group.add(curb);
      this.physics.addStaticBox(cx, 0.08, cz, cw, 0.16, cd);
    }

    // 1b. Pedestrian Zebra Crossings at central intersections
    const zebraMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.85 }), 'paint');
    const zebraCenters: Array<[number, number, number]> = [
      [-11.5, 14, Math.PI / 2],
      [11.5, 14, Math.PI / 2],
      [0, 3.2, 0],
      [0, 24.8, 0],
    ];
    for (const [zx, zz, rotY] of zebraCenters) {
      const zGroup = new THREE.Group();
      zGroup.position.set(zx, 0.068, zz);
      zGroup.rotation.y = rotY;
      for (let s = -4; s <= 4; s++) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.02, 2.8), zebraMat);
        stripe.position.set(s * 1.25, 0, 0);
        stripe.receiveShadow = true;
        zGroup.add(stripe);
      }
      this.group.add(zGroup);
    }

    // 2. Real 3D Speed Breakers (raised humps)
    const breakers: Array<[number, number, number]> = [
      [-24, 14, Math.PI / 2],
      [24, 14, Math.PI / 2],
      [0, 36, 0],
      [0, 78, 0],
    ];
    for (const [bx, bz, rotY] of breakers) {
      const grp = new THREE.Group();
      grp.position.set(bx, 0.04, bz);
      grp.rotation.y = rotY;
      for (let i = -5; i <= 5; i++) {
        const strip = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.14, 1.1, 8, 1, false, 0, Math.PI),
          i % 2 === 0 ? yellowMat : curbDarkMat,
        );
        strip.rotation.z = Math.PI / 2;
        strip.position.set(i * 1.15, 0, 0);
        grp.add(strip);
      }
      this.group.add(grp);
      // Physical speed-bump collider so wheel raycasts compress & rebound suspension
      this.physics.addStaticBoxYaw(bx, 0.06, bz, 12.6, 0.12, 0.36, rotY);
    }

    // 3. 3D Luxury Bus Stop Shelter (near Volvo Bus at x = -14, z = 23.0)
    const shelter = new THREE.Group();
    shelter.position.set(-14, 0, 23.0);
    for (const px of [-2.4, 0, 2.4]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.6, 10), steelMat);
      post.position.set(px, 1.3, 0.85);
      post.castShadow = true;
      shelter.add(post);
    }
    const backPanel = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.2, 0.08), roofGlassMat);
    backPanel.position.set(0, 1.3, 0.85);
    shelter.add(backPanel);
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.14, 2.1), steelMat);
    canopy.position.set(0, 2.65, 0.1);
    canopy.rotation.x = -0.08;
    canopy.castShadow = true;
    shelter.add(canopy);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.12, 0.55), teakMat);
    bench.position.set(0, 0.52, 0.45);
    shelter.add(bench);
    this.group.add(shelter);
    this.physics.addStaticBox(-14, 1.3, 23.85, 5.2, 2.6, 0.3);

    // 4. Roadside Chai Tapri (Tea Stall) at (16, 23.2)
    const tapri = new THREE.Group();
    tapri.position.set(16, 0, 23.2);
    const counter = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.05, 1.0), teakMat);
    counter.position.set(0, 0.525, 0);
    counter.castShadow = true;
    tapri.add(counter);
    for (const px of [-1.3, 1.3]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 8), teakMat);
      p.position.set(px, 1.2, 0.45);
      tapri.add(p);
    }
    const tapriRoof = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.12, 1.8), yellowMat);
    tapriRoof.position.set(0, 2.45, -0.1);
    tapriRoof.rotation.x = 0.18;
    tapriRoof.castShadow = true;
    tapri.add(tapriRoof);
    this.group.add(tapri);
    this.physics.addStaticBox(16, 0.6, 23.2, 2.8, 1.2, 1.1);

    // 5. Central Chowk Roundabout Monument at (0, 52)
    const chowk = new THREE.Group();
    chowk.position.set(0, 0, 52);
    const islandRing = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.4, 0.28, 24), curbLightMat);
    islandRing.position.y = 0.14;
    islandRing.receiveShadow = true;
    chowk.add(islandRing);
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.5, 0.8, 16), sandstoneMat);
    plinth.position.y = 0.55;
    plinth.castShadow = true;
    chowk.add(plinth);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.62, 4.6, 16), sandstoneMat);
    pillar.position.y = 3.2;
    pillar.castShadow = true;
    chowk.add(pillar);
    const capital = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 10), yellowMat);
    capital.position.y = 5.65;
    chowk.add(capital);
    this.group.add(chowk);
    this.physics.addStaticBox(0, 1.5, 52, 5.2, 3.0, 5.2);

    // 6. Indian Highway Overhead Gantry Sign across North-South Avenue at (0, 26)
    const gantry = new THREE.Group();
    gantry.position.set(0, 0, 26);
    for (const gx of [-8.2, 8.2]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 6.6, 10), steelMat);
      post.position.set(gx, 3.3, 0);
      post.castShadow = true;
      gantry.add(post);
      this.physics.addStaticBox(gx, 3.3, 26, 0.5, 6.6, 0.5);
    }
    const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(17.2, 0.36, 0.36), steelMat);
    crossBeam.position.set(0, 6.4, 0);
    gantry.add(crossBeam);

    const signCanvas = document.createElement('canvas');
    signCanvas.width = 512;
    signCanvas.height = 128;
    const sctx = signCanvas.getContext('2d')!;
    sctx.fillStyle = '#15803d';
    sctx.fillRect(0, 0, 512, 128);
    sctx.strokeStyle = '#ffffff';
    sctx.lineWidth = 6;
    sctx.strokeRect(8, 8, 496, 112);
    sctx.fillStyle = '#ffffff';
    sctx.font = 'bold 34px sans-serif';
    sctx.textAlign = 'center';
    sctx.fillText('TAJ MAHAL PLAZA  ↑', 256, 54);
    sctx.font = 'bold 22px sans-serif';
    sctx.fillStyle = '#fef08a';
    sctx.fillText('← BAZAAR ROAD   •   CITY CHOWK →', 256, 94);
    const signTex = new THREE.CanvasTexture(signCanvas);
    signTex.colorSpace = THREE.SRGBColorSpace;
    const signBoard = new THREE.Mesh(
      new THREE.BoxGeometry(8.6, 2.0, 0.14),
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.4 }),
    );
    signBoard.position.set(0, 6.1, 0);
    gantry.add(signBoard);
    this.group.add(gantry);

    // 7b. Indian NHAI Green Highway Gantry for 2KM Airport Speedway (x = 92, z = 14)
    const airGantry = new THREE.Group();
    airGantry.position.set(92, 0, 14);
    airGantry.rotation.y = Math.PI / 2;
    for (const gx of [-8.2, 8.2]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 6.6, 10), steelMat);
      post.position.set(gx, 3.3, 0);
      post.castShadow = true;
      airGantry.add(post);
      this.physics.addStaticBox(92, 3.3, 14 + gx, 0.5, 6.6, 0.5);
    }
    const airBeam = new THREE.Mesh(new THREE.BoxGeometry(17.2, 0.36, 0.36), steelMat);
    airBeam.position.set(0, 6.4, 0);
    airGantry.add(airBeam);

    const airCanvas = document.createElement('canvas');
    airCanvas.width = 512;
    airCanvas.height = 128;
    const actx = airCanvas.getContext('2d')!;
    actx.fillStyle = '#14532d';
    actx.fillRect(0, 0, 512, 128);
    actx.strokeStyle = '#ffffff';
    actx.lineWidth = 6;
    actx.strokeRect(8, 8, 496, 112);
    actx.fillStyle = '#ffffff';
    actx.font = 'bold 32px sans-serif';
    actx.textAlign = 'center';
    actx.fillText('AIRPORT 2KM SPEEDWAY  ↑', 256, 52);
    actx.font = 'bold 21px sans-serif';
    actx.fillStyle = '#fde047';
    actx.fillText('NHAI EXPRESSWAY  •  MAX SPEED TEST', 256, 94);
    const airTex = new THREE.CanvasTexture(airCanvas);
    airTex.colorSpace = THREE.SRGBColorSpace;
    const airBoard = new THREE.Mesh(
      new THREE.BoxGeometry(9.2, 2.1, 0.14),
      new THREE.MeshStandardMaterial({ map: airTex, roughness: 0.4 }),
    );
    airBoard.position.set(0, 6.1, 0);
    airGantry.add(airBoard);
    this.group.add(airGantry);

    // 8. 3D Traffic Signals at Main Intersection (0, 14)
    const greenLightMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.5 });
    const redLightMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 1.5 });
    for (const [tx, tz, rotY] of [
      [-8.2, 6.2, 0],
      [8.2, 21.8, Math.PI],
    ] as Array<[number, number, number]>) {
      const sig = new THREE.Group();
      sig.position.set(tx, 0, tz);
      sig.rotation.y = rotY;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 4.4, 8), curbDarkMat);
      pole.position.y = 2.2;
      sig.add(pole);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.95, 0.36), curbDarkMat);
      box.position.y = 4.2;
      sig.add(box);
      const rLens = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), redLightMat);
      rLens.position.set(0, 4.48, 0.18);
      const gLens = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), greenLightMat);
      gLens.position.set(0, 3.92, 0.18);
      sig.add(rLens, gLens);
      this.group.add(sig);
      this.physics.addStaticBox(tx, 2.2, tz, 0.35, 4.4, 0.35);
    }

    // 9. Roadside Indian Bazaar Thela Carts & Stalls
    const cartColors = [0xdc2626, 0x2563eb, 0xf59e0b];
    for (const [idx, [cx, cz]] of (
      [
        [-22, 22.8],
        [24, 22.8],
        [-10, 40],
      ] as Array<[number, number]>
    ).entries()) {
      const cart = new THREE.Group();
      cart.position.set(cx, 0, cz);
      const bed = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.18, 1.3), teakMat);
      bed.position.y = 0.85;
      bed.castShadow = true;
      cart.add(bed);
      const canopy = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.1, 1.6),
        new THREE.MeshStandardMaterial({ color: cartColors[idx % cartColors.length], roughness: 0.7 }),
      );
      canopy.position.y = 2.15;
      cart.add(canopy);
      for (const wx of [-0.9, 0.9]) {
        for (const wz of [-0.65, 0.65]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 12), teakMat);
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(wx, 0.32, wz);
          cart.add(wheel);
        }
      }
      this.group.add(cart);
      this.physics.addStaticBox(cx, 0.9, cz, 2.5, 1.8, 1.4);
    }
  }

  public setNightMode(isNight: boolean): void {
    this.lampBulbMat.emissiveIntensity = isNight ? 3.2 : 0.4;
  }

  private buildTajMahal(): void {
    // Detailed & Interior-Accessible Taj Mahal Complex centered at (0, -64) facing South (+Z)
    const tajZ = -64;
    const marbleTex = makeMarbleTexture();
    const marbleMat = wetTag(
      new THREE.MeshStandardMaterial({
        map: marbleTex,
        color: 0xece3d3,
        roughness: 0.42,
        metalness: 0.04,
      }),
      'stone',
    );
    const trimMarbleMat = new THREE.MeshStandardMaterial({
      color: 0xc9bca6,
      roughness: 0.55,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      metalness: 0.85,
      roughness: 0.25,
    });
    const sandstoneMat = wetTag(
      new THREE.MeshStandardMaterial({
        color: 0xb05b3b,
        roughness: 0.85,
        bumpMap: this.stoneBump,
        bumpScale: 0.04,
      }),
      'stone',
    );

    // Red sandstone forecourt base (z = -17.5 .. -88)
    const forecourt = new THREE.Mesh(new THREE.BoxGeometry(58, 0.24, 71), sandstoneMat);
    forecourt.position.set(0, 0.12, tajZ + 11.5);
    forecourt.receiveShadow = true;
    this.group.add(forecourt);

    // ---- Mughal Charbagh Garden (z = -18 .. -46) ----------------------------
    const charbaghLawnMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0x2f6b2f, roughness: 0.92 }),
      'grass',
    );
    const hedgeMat = new THREE.MeshStandardMaterial({ color: 0x1e4d23, roughness: 0.88 });
    const cypressMat = new THREE.MeshStandardMaterial({ color: 0x173f1e, roughness: 0.85 });
    const lanternGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffefc2,
      emissive: 0xffb84d,
      emissiveIntensity: 1.4,
      roughness: 0.3,
    });
    const brassLanternMat = new THREE.MeshStandardMaterial({
      color: 0xb8862d,
      metalness: 0.8,
      roughness: 0.3,
    });

    // 4 Symmetric Charbagh Lawn Quadrants (flanking N-S pool & E-W cross walkway at z = -32)
    const lawnQuadrants: Array<[number, number, number, number]> = [
      [-15.5, -25.0, 17.5, 10.5],
      [15.5, -25.0, 17.5, 10.5],
      [-15.5, -39.5, 17.5, 11.0],
      [15.5, -39.5, 17.5, 11.0],
    ];
    for (const [lx, lz, lw, ld] of lawnQuadrants) {
      const lawn = new THREE.Mesh(new THREE.BoxGeometry(lw, 0.06, ld), charbaghLawnMat);
      lawn.position.set(lx, 0.25, lz);
      lawn.receiveShadow = true;
      this.group.add(lawn);

      // Trimmed boxwood hedge border around each lawn quadrant
      for (const zOff of [-ld / 2 + 0.35, ld / 2 - 0.35]) {
        const hedgeZ = new THREE.Mesh(new THREE.BoxGeometry(lw - 0.4, 0.46, 0.55), hedgeMat);
        hedgeZ.position.set(lx, 0.5, lz + zOff);
        hedgeZ.castShadow = true;
        this.group.add(hedgeZ);
      }
      for (const xOff of [-lw / 2 + 0.35, lw / 2 - 0.35]) {
        const hedgeX = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.46, ld - 1.2), hedgeMat);
        hedgeX.position.set(lx + xOff, 0.5, lz);
        hedgeX.castShadow = true;
        this.group.add(hedgeX);
      }
    }

    // Central Turquoise Reflecting Pool with raised marble stone coping (z = -19 .. -45)
    const poolFrame = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.38, 27.6), marbleMat);
    poolFrame.position.set(0, 0.2, -32.2);
    poolFrame.receiveShadow = true;
    this.group.add(poolFrame);

    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0x0e8aa3,
      roughness: 0.05,
      metalness: 0.14,
      clearcoat: 1.0,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(6.2, 26.0), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0.4, -32.2);
    this.group.add(water);

    // Central Marble Hauz (raised viewing platform) at Charbagh intersection (0, -32.2)
    const hauz = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.44, 4.4), marbleMat);
    hauz.position.set(0, 0.22, -32.2);
    hauz.receiveShadow = true;
    this.group.add(hauz);

    // Sculpted Marble Lotus Fountain Bowls & Water Jets along the Reflecting Pool
    const waterJetMat = new THREE.MeshStandardMaterial({
      color: 0xe0f7ff,
      emissive: 0x67e8f9,
      emissiveIntensity: 0.45,
      transparent: true,
      opacity: 0.78,
    });
    for (const fz of [-21.5, -25.5, -29.0, -35.4, -39.0, -43.0]) {
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.24, 0.34, 12), trimMarbleMat);
      bowl.position.set(0, 0.46, fz);
      this.group.add(bowl);

      const jet = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1.25, 8), waterJetMat);
      jet.position.set(0, 1.2, fz);
      this.group.add(jet);
    }

    // Manicured Cypress Trees lining the Reflecting Pool
    for (const side of [-1, 1]) {
      for (const cz of [-21.5, -26.5, -37.5, -42.5]) {
        const cx = side * 5.4;
        const cPot = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.55, 0.36, 10), trimMarbleMat);
        cPot.position.set(cx, 0.42, cz);
        this.group.add(cPot);

        const cTier1 = new THREE.Mesh(new THREE.ConeGeometry(0.75, 2.5, 10), cypressMat);
        cTier1.position.set(cx, 1.85, cz);
        cTier1.castShadow = true;
        this.group.add(cTier1);

        const cTier2 = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.2, 10), cypressMat);
        cTier2.position.set(cx, 3.05, cz);
        cTier2.castShadow = true;
        this.group.add(cTier2);

        const cTip = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.4, 8), cypressMat);
        cTip.position.set(cx, 4.15, cz);
        this.group.add(cTip);
      }
    }

    // Warm Heritage Courtyard Lanterns along Charbagh Pathways
    const lanternCoords: Array<[number, number]> = [
      [-5.2, -19.5], [5.2, -19.5],
      [-14.0, -30.0], [14.0, -30.0],
      [-14.0, -34.4], [14.0, -34.4],
      [-5.2, -44.8], [5.2, -44.8],
    ];
    for (const [lx, lz] of lanternCoords) {
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 1.2, 8), sandstoneMat);
      ped.position.set(lx, 0.84, lz);
      ped.castShadow = true;
      this.group.add(ped);

      const capBase = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.14, 8), brassLanternMat);
      capBase.position.set(lx, 1.5, lz);
      this.group.add(capBase);

      const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.18, 0.42, 8), lanternGlowMat);
      glass.position.set(lx, 1.78, lz);
      this.group.add(glass);

      const domeCap = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.26, 8), brassLanternMat);
      domeCap.position.set(lx, 2.12, lz);
      this.group.add(domeCap);
    }

    // Grand Mughal Gateway (Darwaza-i-Rauza) framing the South Entrance at z = -17.5
    const darwazaZ = -17.5;
    const darwaza = new THREE.Group();
    this.group.add(darwaza);

    for (const side of [-1, 1]) {
      const px = side * 6.9;
      const pier = new THREE.Mesh(new THREE.BoxGeometry(5.2, 8.6, 4.2), sandstoneMat);
      pier.position.set(px, 4.3, darwazaZ);
      pier.castShadow = true;
      pier.receiveShadow = true;
      darwaza.add(pier);
      this.physics.addStaticBox(px, 4.3, darwazaZ, 5.2, 8.6, 4.2);

      // White marble inlay border panels on the gateway piers
      const inlay = new THREE.Mesh(new THREE.BoxGeometry(3.4, 5.8, 4.32), trimMarbleMat);
      inlay.position.set(px, 4.1, darwazaZ);
      darwaza.add(inlay);

      // Octagonal flanking corner turret
      const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 10.0, 8), sandstoneMat);
      turret.position.set(px + side * 2.6, 5.0, darwazaZ + 2.0);
      turret.castShadow = true;
      darwaza.add(turret);

      const tDome = new THREE.Mesh(
        new THREE.SphereGeometry(0.65, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.6),
        marbleMat,
      );
      tDome.position.set(px + side * 2.6, 10.1, darwazaZ + 2.0);
      darwaza.add(tDome);
    }

    // Gateway upper Pishtaq arch lintel (leaving 8.6m wide x 6.2m tall open portal!)
    const gateLintel = new THREE.Mesh(new THREE.BoxGeometry(8.6, 3.2, 4.0), sandstoneMat);
    gateLintel.position.set(0, 7.8, darwazaZ);
    gateLintel.castShadow = true;
    darwaza.add(gateLintel);
    this.physics.addStaticBox(0, 7.8, darwazaZ, 8.6, 3.2, 4.0);

    const gateInlay = new THREE.Mesh(new THREE.BoxGeometry(6.8, 2.2, 4.12), marbleMat);
    gateInlay.position.set(0, 7.9, darwazaZ);
    darwaza.add(gateInlay);

    // Roofline marble chhatri domes atop the Darwaza
    for (const cx of [-4.2, 0, 4.2]) {
      const chBase = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.05, 0.3, 8), trimMarbleMat);
      chBase.position.set(cx, 9.55, darwazaZ);
      darwaza.add(chBase);

      for (let k = 0; k < 4; k++) {
        const ang = (k * Math.PI) / 2 + Math.PI / 4;
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.4, 8), marbleMat);
        col.position.set(cx + Math.cos(ang) * 0.65, 10.4, darwazaZ + Math.sin(ang) * 0.65);
        darwaza.add(col);
      }

      const chDome = new THREE.Mesh(
        new THREE.SphereGeometry(1.05, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.6),
        marbleMat,
      );
      chDome.position.set(cx, 11.1, darwazaZ);
      chDome.castShadow = true;
      darwaza.add(chDome);

      const chFinial = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.08, 0.75, 8), goldMat);
      chFinial.position.set(cx, 12.4, darwazaZ);
      darwaza.add(chFinial);
    }

    // Main White Marble Plinth (36m x 36m x 1.6m)
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(36, 1.6, 36), marbleMat);
    plinth.position.set(0, 0.8, tajZ);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    this.group.add(plinth);
    this.physics.addStaticBox(0, 0.8, tajZ, 36, 1.6, 36);

    // Walkable marble stairs on South side (using Rapier autostep steps!)
    for (let s = 0; s < 5; s++) {
      const stepH = 0.32;
      const stepY = s * stepH + stepH / 2;
      const stepZ = tajZ + 18 + (5 - s) * 0.7;
      const step = new THREE.Mesh(new THREE.BoxGeometry(8.5, stepH, 0.75), marbleMat);
      step.position.set(0, stepY, stepZ);
      step.receiveShadow = true;
      step.castShadow = true;
      this.group.add(step);
      this.physics.addStaticBox(0, stepY, stepZ, 8.5, stepH, 0.75);
    }

    // 4 Corner Minarets + Main Mausoleum (destructible by Bulldozer!)
    const tajGroup = new THREE.Group();
    this.group.add(tajGroup);
    const tajBodies: RAPIER.RigidBody[] = [];

    const minaretOffsets: Array<[number, number]> = [
      [-15.5, -15.5],
      [15.5, -15.5],
      [-15.5, 15.5],
      [15.5, 15.5],
    ];
    for (const [mx, mz] of minaretOffsets) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.8, 1.2, 8), marbleMat);
      base.position.set(mx, 2.2, tajZ + mz);
      base.castShadow = true;
      tajGroup.add(base);

      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.45, 18, 16), marbleMat);
      shaft.position.set(mx, 11.8, tajZ + mz);
      shaft.castShadow = true;
      tajGroup.add(shaft);

      // 3 minaret balconies
      for (const by of [7.5, 13.0, 18.5]) {
        const bal = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.35, 0.45, 16), trimMarbleMat);
        bal.position.set(mx, by, tajZ + mz);
        bal.castShadow = true;
        tajGroup.add(bal);
      }

      // Minaret chhatri dome
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1.1, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), marbleMat);
      cap.position.set(mx, 21.6, tajZ + mz);
      tajGroup.add(cap);

      const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.14, 1.4, 8), goldMat);
      finial.position.set(mx, 23.1, tajZ + mz);
      tajGroup.add(finial);

      tajBodies.push(this.physics.addStaticBox(mx, 10, tajZ + mz, 3.0, 18, 3.0));
    }

    // Main Mausoleum Structure (20m x 20m, open on all 4 sides with central doorways so you can walk inside!)
    const wallH = 12.5;
    const baseTop = 1.6;
    const wallCenterY = baseTop + wallH / 2;

    // 4 Corner Solid Wall Piers (leaving 5m wide open portals on N/S/E/W!)
    const cornerOffsets: Array<[number, number]> = [
      [-6.5, -6.5],
      [6.5, -6.5],
      [-6.5, 6.5],
      [6.5, 6.5],
    ];
    for (const [cx, cz] of cornerOffsets) {
      const pier = new THREE.Mesh(new THREE.BoxGeometry(7.0, wallH, 7.0), marbleMat);
      pier.position.set(cx, wallCenterY, tajZ + cz);
      pier.castShadow = true;
      pier.receiveShadow = true;
      tajGroup.add(pier);
      tajBodies.push(this.physics.addStaticBox(cx, wallCenterY, tajZ + cz, 7.0, wallH, 7.0));
    }

    // Upper lintels / Pishtaq arches above the 4 open doorways (leaving 5.5m high entrance!)
    const lintelH = 7.0;
    const lintelY = baseTop + 5.5 + lintelH / 2;
    const lintelSpecs: Array<[number, number, number, number]> = [
      [0, tajZ + 8.5, 6.0, 3.0],
      [0, tajZ - 8.5, 6.0, 3.0],
      [-8.5, tajZ, 3.0, 6.0],
      [8.5, tajZ, 3.0, 6.0],
    ];
    for (const [lx, lz, lw, ld] of lintelSpecs) {
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(lw, lintelH, ld), marbleMat);
      lintel.position.set(lx, lintelY, lz);
      lintel.castShadow = true;
      tajGroup.add(lintel);
    }

    // Roof slab & Pietra-dura cornice
    const roofSlab = new THREE.Mesh(new THREE.BoxGeometry(20.6, 1.0, 20.6), trimMarbleMat);
    roofSlab.position.set(0, baseTop + wallH + 0.5, tajZ);
    roofSlab.castShadow = true;
    roofSlab.receiveShadow = true;
    tajGroup.add(roofSlab);

    // Projecting Pishtaq Grand Arch Portals on all 4 sides
    const pishtaqSpecs: Array<[number, number, number]> = [
      [0, tajZ + 10.2, 0],
      [0, tajZ - 10.2, Math.PI],
      [-10.2, tajZ, -Math.PI / 2],
      [10.2, tajZ, Math.PI / 2],
    ];
    for (const [px, pz, rotY] of pishtaqSpecs) {
      const pGrp = new THREE.Group();
      pGrp.position.set(px, baseTop, pz);
      pGrp.rotation.y = rotY;
      // Tall Pishtaq frame rising above main parapet
      const topBar = new THREE.Mesh(new THREE.BoxGeometry(8.2, 2.4, 0.7), marbleMat);
      topBar.position.set(0, wallH + 1.1, 0);
      pGrp.add(topBar);
      for (const sx of [-3.6, 3.6]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(1.0, wallH + 2.2, 0.7), marbleMat);
        jamb.position.set(sx, (wallH + 2.2) / 2, 0);
        pGrp.add(jamb);
        const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 1.4, 8), goldMat);
        spire.position.set(sx, wallH + 2.9, 0);
        pGrp.add(spire);
      }
      tajGroup.add(pGrp);
    }

    // Drum & True Bulbous Mughal Onion Dome (LatheGeometry)
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 5.7, 3.8, 32), marbleMat);
    drum.position.set(0, baseTop + wallH + 2.8, tajZ);
    drum.castShadow = true;
    tajGroup.add(drum);

    const domePoints: THREE.Vector2[] = [
      new THREE.Vector2(5.45, 0.0),
      new THREE.Vector2(5.95, 1.2),
      new THREE.Vector2(6.35, 2.8),
      new THREE.Vector2(6.1, 4.6),
      new THREE.Vector2(4.9, 6.5),
      new THREE.Vector2(2.8, 8.2),
      new THREE.Vector2(1.0, 9.3),
      new THREE.Vector2(0.15, 9.9),
      new THREE.Vector2(0.0, 10.1),
    ];
    const onionDomeGeo = new THREE.LatheGeometry(domePoints, 32);
    const onionDome = new THREE.Mesh(onionDomeGeo, marbleMat);
    onionDome.position.set(0, baseTop + wallH + 4.4, tajZ);
    onionDome.castShadow = true;
    tajGroup.add(onionDome);

    const mainFinial = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.36, 4.0, 12), goldMat);
    mainFinial.position.set(0, baseTop + wallH + 16.2, tajZ);
    tajGroup.add(mainFinial);

    // 4 Corner Roof Chhatri Pavilions (columns + dome + gold finial)
    for (const [cx, cz] of [[-6.5, -6.5], [6.5, -6.5], [-6.5, 6.5], [6.5, 6.5]]) {
      const chhatri = new THREE.Group();
      chhatri.position.set(cx, baseTop + wallH + 1.0, tajZ + cz);
      for (let k = 0; k < 6; k++) {
        const ang = (k * Math.PI * 2) / 6;
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 2.2, 8), marbleMat);
        col.position.set(Math.cos(ang) * 1.5, 1.1, Math.sin(ang) * 1.5);
        chhatri.add(col);
      }
      const cDome = new THREE.Mesh(new THREE.SphereGeometry(1.85, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.65), marbleMat);
      cDome.position.y = 2.15;
      cDome.castShadow = true;
      chhatri.add(cDome);
      const cFinial = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.12, 1.1, 8), goldMat);
      cFinial.position.y = 4.3;
      chhatri.add(cFinial);
      tajGroup.add(chhatri);
    }

    this.destructibles.push({
      id: 'taj-mahal',
      name: 'Taj Mahal',
      mesh: tajGroup,
      bodies: tajBodies,
      cx: 0,
      cz: tajZ,
      radius: 17.5,
      color: 0xf6f3eb,
      destroyed: false,
    });

    // Flanking Red Sandstone Mosque (West) & Jawab (East) Pavilions
    const redSandMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xa64b36, roughness: 0.85 }),
      'stone',
    );
    for (const [pIdx, sideX] of ([-26, 26] as const).entries()) {
      const pav = new THREE.Group();
      pav.position.set(sideX, 0, tajZ);
      const pavBody = new THREE.Mesh(new THREE.BoxGeometry(8.5, 6.8, 14.0), redSandMat);
      pavBody.position.y = 3.4;
      pavBody.castShadow = true;
      pavBody.receiveShadow = true;
      pav.add(pavBody);
      for (const dz of [-4.2, 0, 4.2]) {
        const pDome = new THREE.Mesh(new THREE.SphereGeometry(dz === 0 ? 2.4 : 1.6, 16, 12), marbleMat);
        pDome.position.set(0, 7.3, dz);
        pav.add(pDome);
      }
      this.group.add(pav);
      const pavBodyCol = this.physics.addStaticBox(sideX, 3.4, tajZ, 8.5, 6.8, 14.0);
      this.destructibles.push({
        id: `taj-pav-${pIdx}`,
        name: pIdx === 0 ? 'West Mosque' : 'East Jawab',
        mesh: pav,
        bodies: [pavBodyCol],
        cx: sideX,
        cz: tajZ,
        radius: 8.5,
        color: 0xa64b36,
        destroyed: false,
      });
    }

    // Interior Cenotaphs (visible & accessible when you walk inside!)
    const cenotaph1 = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 2.6), trimMarbleMat);
    cenotaph1.position.set(-1.1, baseTop + 0.55, tajZ);
    cenotaph1.castShadow = true;
    const cenotaph2 = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.95, 2.3), trimMarbleMat);
    cenotaph2.position.set(1.1, baseTop + 0.48, tajZ);
    cenotaph2.castShadow = true;
    this.group.add(cenotaph1, cenotaph2);
    this.physics.addStaticBox(-1.1, baseTop + 0.55, tajZ, 1.4, 1.1, 2.6);
    this.physics.addStaticBox(1.1, baseTop + 0.48, tajZ, 1.2, 0.95, 2.3);
  }

  private buildRamMandir(): void {
    const rx = this.ramMandirBounds.cx;
    const rz = this.ramMandirBounds.cz;
    const temple = new THREE.Group();
    this.group.add(temple);

    // Physics colliders for the Ram Mandir complex (scaled to real-world 380:250:161 ft ratio)
    // Sized for the 70m target below: grow = 70/24 ≈ 2.92× the old 24m fit.
    const grow = 70 / 24;
    this.physics.addStaticBox(rx, 0.7 * grow, rz, 17 * grow, 1.4 * grow, 24 * grow);
    this.physics.addStaticBox(rx, 14.4, rz - 0.5 * grow, 12 * grow, 8.5 * grow, 17 * grow);

    // Lightweight 12-tri shadow hull so the temple casts a crisp ground shadow with zero lag
    const shadowHull = new THREE.Mesh(
      new THREE.BoxGeometry(12 * grow, 9 * grow, 17 * grow),
      new THREE.MeshBasicMaterial({ color: 0xc97b53 }),
    );
    shadowHull.position.set(rx, 4.6 * grow, rz);
    shadowHull.castShadow = true;
    temple.add(shadowHull);

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/ram_temple.glb`)
      .then((gltf) => {
        const model = gltf.scene;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = false;
          m.receiveShadow = true;
          const mat = m.material as THREE.MeshStandardMaterial & { transmission?: number };
          if (mat) {
            if (typeof mat.transmission === 'number' && mat.transmission > 0) {
              mat.transmission = 0;
              mat.transparent = true;
              mat.opacity = 0.5;
            }
            if (typeof mat.roughness === 'number') mat.roughness = Math.max(0.12, mat.roughness);
          }
        });
        // Real Ayodhya Ram Mandir is 116m (380 ft) L x 76m (250 ft) W x 49m (161 ft) H.
        // Fit to 70m length — a monumental, near-real-life presence that still
        // clears the north-south road (x ±10.5) and the Taj complex at (0,-14).
        const rawBox = new THREE.Box3().setFromObject(model);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const rawMaxHoriz = Math.max(rawSize.x, rawSize.z, 0.001);
        const targetLength = 70;
        const fitScale = targetLength / rawMaxHoriz;
        model.scale.setScalar(fitScale);
        model.updateMatrixWorld(true);
        const fittedBox = new THREE.Box3().setFromObject(model);
        model.position.set(rx, -fittedBox.min.y + 0.05, rz);
        shadowHull.visible = false;
        temple.add(model);
      })
      .catch((err: unknown) => {
        console.warn('[world] ram_temple.glb failed to load:', err);
      });
  }

  private buildIndianNeighborhood(): void {
    type HomeStyle =
      | 'modern-villa'
      | 'veranda-bungalow'
      | 'jaipur-haveli'
      | 'courtyard-duplex'
      | 'mumbai-apartment'
      | 'brick-townhouse'
      | 'step-terrace'
      | 'cafe-penthouse';

    const specs: Array<{
      x: number;
      z: number;
      w: number;
      d: number;
      storeys: 2 | 3;
      style: HomeStyle;
      label: string;
      wall: string;
      trim: string;
      accent: number;
      faceDir: 1 | -1;
    }> = [
      {
        x: -32, z: 35, w: 14.5, d: 12.5, storeys: 2, style: 'modern-villa',
        label: 'Modern Glass & Concrete Villa', wall: '#e2e8f0', trim: '#334155', accent: 0x0ea5e9, faceDir: -1,
      },
      {
        x: -56, z: 35, w: 14.5, d: 12.5, storeys: 2, style: 'veranda-bungalow',
        label: 'Classic Indian Veranda Bungalow', wall: '#f4e8d4', trim: '#9e472a', accent: 0xd97706, faceDir: -1,
      },
      {
        x: 34, z: 35, w: 14.5, d: 12.5, storeys: 2, style: 'jaipur-haveli',
        label: 'Jaipur Pink Sandstone Haveli', wall: '#e8a898', trim: '#8c3528', accent: 0xe11d48, faceDir: -1,
      },
      {
        x: 58, z: 35, w: 14.5, d: 12.5, storeys: 2, style: 'courtyard-duplex',
        label: 'Contemporary Courtyard Duplex', wall: '#f3efe6', trim: '#5c3c24', accent: 0x16a34a, faceDir: -1,
      },
      {
        x: -36, z: -2, w: 14.5, d: 12.5, storeys: 3, style: 'mumbai-apartment',
        label: 'Mumbai 3-Storey Apartment Block', wall: '#d8ece6', trim: '#285e54', accent: 0x0d9488, faceDir: 1,
      },
      {
        x: -60, z: -2, w: 14.5, d: 12.5, storeys: 2, style: 'brick-townhouse',
        label: 'Minimalist Brick & Timber Townhouse', wall: '#b85d43', trim: '#292524', accent: 0xea580c, faceDir: 1,
      },
      {
        x: 38, z: -2, w: 14.5, d: 12.5, storeys: 3, style: 'step-terrace',
        label: 'Rajasthani Step-Terrace House', wall: '#edd5aa', trim: '#8c5228', accent: 0xd97706, faceDir: 1,
      },
      {
        x: 62, z: -2, w: 14.5, d: 12.5, storeys: 3, style: 'cafe-penthouse',
        label: 'Modern Corner Cafe & Penthouse', wall: '#f8fafc', trim: '#1e293b', accent: 0x2563eb, faceDir: 1,
      },
    ];

    const terracottaTex = makeTerracottaTileTexture();
    const terracottaMat = wetTag(
      new THREE.MeshStandardMaterial({ map: terracottaTex, roughness: 0.78 }),
      'stone',
    );
    const floorTex = makeIndianFloorTileTexture();
    const floorMat = wetTag(
      new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.65 }),
      'stone',
    );
    const jaaliTex = makeJaaliTexture('#c45c38');
    const jaaliMat = new THREE.MeshStandardMaterial({
      map: jaaliTex,
      transparent: true,
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      roughness: 0.85,
    });

    const teakMat = new THREE.MeshStandardMaterial({ color: 0x5c3419, roughness: 0.68 });
    const tankMat = new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.6 });
    const stonePlinthMat = new THREE.MeshStandardMaterial({
      color: 0xb99d80,
      roughness: 0.88,
      bumpMap: this.stoneBump,
      bumpScale: 0.03,
    });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.36,
      roughness: 0.1,
      metalness: 0.25,
    });
    const railGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.42,
      roughness: 0.12,
    });
    const steelRailMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      metalness: 0.75,
      roughness: 0.3,
    });
    const warmInteriorMat = new THREE.MeshStandardMaterial({
      color: 0xfff1d0,
      emissive: 0xffd28a,
      emissiveIntensity: 0.65,
      roughness: 0.4,
    });
    const potMat = new THREE.MeshStandardMaterial({ color: 0xb4532a, roughness: 0.85 });
    const plantMat = new THREE.MeshStandardMaterial({ color: 0x2d7a3a, roughness: 0.8 });

    const plinthH = 0.24;
    const floorH = 3.5;
    const slabT = 0.24;
    const wallT = 0.32;
    const doorW = 2.6;
    const doorH = 2.65;

    for (const [hIdx, b] of specs.entries()) {
      const houseBodies: RAPIER.RigidBody[] = [];
      const tex = makeIndianHouseFacade(b.wall, b.trim);
      const wallMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.84,
        bumpMap: this.stoneBump,
        bumpScale: 0.02,
      });
      const trimMat = new THREE.MeshStandardMaterial({ color: b.trim, roughness: 0.75 });
      const accentMat = new THREE.MeshStandardMaterial({ color: b.accent, roughness: 0.65 });
      const stairMat = new THREE.MeshStandardMaterial({
        color: b.style === 'modern-villa' || b.style === 'cafe-penthouse' ? 0x94a3b8 : 0x7c4a2d,
        roughness: 0.72,
      });

      const houseGroup = new THREE.Group();
      this.group.add(houseGroup);

      const addBox = (
        cx: number,
        cy: number,
        cz: number,
        w: number,
        h: number,
        d: number,
        mat: THREE.Material,
        withCollider = true,
      ) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        m.position.set(cx, cy, cz);
        m.castShadow = true;
        m.receiveShadow = true;
        houseGroup.add(m);
        if (withCollider) {
          houseBodies.push(this.physics.addStaticBox(cx, cy, cz, w, h, d));
        }
        return m;
      };

      // Walkable staircase helper: 15 steps rising by `totalRise` along Z
      const addStairFlight = (
        sx: number,
        baseY: number,
        startZ: number,
        dirZ: 1 | -1,
        totalRise: number,
        stairW = 1.5,
      ) => {
        const steps = 15;
        const stepH = totalRise / steps;
        const stepD = 0.34;
        for (let s = 0; s < steps; s++) {
          const sy = baseY + s * stepH + stepH / 2;
          const sz = startZ + dirZ * (s * stepD + stepD / 2);
          addBox(sx, sy, sz, stairW, stepH, stepD + 0.04, stairMat, true);
        }
      };

      const leftX = b.x - b.w / 2;
      const rightX = b.x + b.w / 2;
      const frontZ = b.z + b.faceDir * (b.d / 2);
      const backZ = b.z - b.faceDir * (b.d / 2);

      // 1. Raised Plinth + Front Entry Step
      addBox(b.x, plinthH / 2, b.z, b.w + 0.6, plinthH, b.d + 0.6, stonePlinthMat, true);
      const stepZ = frontZ + b.faceDir * 0.55;
      addBox(b.x, 0.06, stepZ, 3.6, 0.12, 0.7, stonePlinthMat, true);

      // Ground Floor Interior Tile
      addBox(b.x, plinthH + 0.02, b.z, b.w - wallT * 2, 0.04, b.d - wallT * 2, floorMat, false);

      // Helper to build a walkable floor shell with open front doorway & windows
      const buildStoreyWalls = (
        floorBaseY: number,
        levelH: number,
        isGround: boolean,
        dScale = 1,
        zShift = 0,
      ) => {
        const effD = b.d * dScale;
        const cz = b.z + zShift;
        const fZ = cz + b.faceDir * (effD / 2);
        const bZ = cz - b.faceDir * (effD / 2);
        const wY = floorBaseY + levelH / 2;

        // Back wall
        addBox(b.x, wY, bZ + b.faceDir * (wallT / 2), b.w, levelH, wallT, wallMat, true);

        // Left & Right side walls (with glass window strips on modern styles)
        for (const sx of [leftX + wallT / 2, rightX - wallT / 2]) {
          addBox(sx, wY, cz, wallT, levelH, effD, wallMat, true);
          if (b.style === 'modern-villa' || b.style === 'cafe-penthouse') {
            addBox(sx, floorBaseY + 1.75, cz, wallT + 0.06, 1.5, effD * 0.45, glassMat, false);
          }
        }

        // Front wall split around central 2.6m wide open doorway
        const pierW = (b.w - doorW) / 2;
        for (const dir of [-1, 1]) {
          const px = b.x + dir * (doorW / 2 + pierW / 2);
          addBox(px, wY, fZ - b.faceDir * (wallT / 2), pierW, levelH, wallT, wallMat, true);

          // Front windows
          const winY = floorBaseY + 1.75;
          addBox(px, winY, fZ - b.faceDir * (wallT / 2), Math.min(2.2, pierW * 0.55), 1.35, wallT + 0.08, glassMat, false);
          if (b.style !== 'modern-villa') {
            addBox(px, winY + 0.78, fZ + b.faceDir * 0.16, Math.min(2.4, pierW * 0.62), 0.1, 0.45, trimMat, false);
          }
        }

        // Lintel above open doorway
        const lintelH = levelH - doorH;
        const lintelY = floorBaseY + doorH + lintelH / 2;
        addBox(b.x, lintelY, fZ - b.faceDir * (wallT / 2), doorW, lintelH, wallT, wallMat, true);

        // Teak/steel doorframe
        addBox(b.x, floorBaseY + doorH + 0.04, fZ - b.faceDir * (wallT / 2), doorW + 0.12, 0.12, wallT + 0.1, teakMat, false);

        // Ceiling lamp inside
        const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.38, 0.14, 10), warmInteriorMat);
        lamp.position.set(b.x, floorBaseY + levelH - 0.12, cz);
        houseGroup.add(lamp);

        if (isGround) {
          // Ground floor welcoming potted plants flanking doorway
          for (const dir of [-1, 1]) {
            const pX = b.x + dir * (doorW / 2 + 0.55);
            const pZ = fZ + b.faceDir * 0.45;
            const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.17, 0.38, 10), potMat);
            pot.position.set(pX, plinthH + 0.19, pZ);
            houseGroup.add(pot);
            const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(0.34, 0), plantMat);
            bush.position.set(pX, plinthH + 0.56, pZ);
            houseGroup.add(bush);
          }
        }
      };

      // Build Ground Floor (Level 1)
      buildStoreyWalls(plinthH, floorH, true);

      // Style-specific Ground Floor Details
      if (b.style === 'veranda-bungalow' || b.style === 'jaipur-haveli') {
        // Front pillared verandah / arcade
        const porchZ = frontZ + b.faceDir * 1.4;
        addBox(b.x, plinthH / 2, porchZ, b.w, plinthH, 2.2, stonePlinthMat, true);
        for (const cxOff of [-b.w / 2 + 0.6, -2.1, 2.1, b.w / 2 - 0.6]) {
          addBox(b.x + cxOff, plinthH + floorH / 2, frontZ + b.faceDir * 2.1, 0.34, floorH, 0.34, trimMat, true);
        }
      } else if (b.style === 'cafe-penthouse') {
        // Cafe striped awning + outdoor bistro tables
        addBox(b.x, plinthH + 2.85, frontZ + b.faceDir * 1.15, b.w - 1.2, 0.14, 2.1, accentMat, false);
        for (const txOff of [-4.0, 4.0]) {
          const tZ = frontZ + b.faceDir * 1.5;
          addBox(b.x + txOff, plinthH + 0.38, tZ, 0.9, 0.76, 0.9, teakMat, true);
        }
      }

      // Stairwell positions:
      // Flight 1 (Ground -> Floor 2) on RIGHT interior side
      const stair1X = rightX - wallT - 0.95;
      const stairStartZ = backZ + b.faceDir * 1.6;
      addStairFlight(stair1X, plinthH, stairStartZ, b.faceDir, floorH + slabT, 1.5);

      // Build Upper Storeys (Level 2, and Level 3 if 3 storeys)
      const slabY2 = plinthH + floorH + slabT / 2;
      const topY2 = plinthH + floorH + slabT;

      // 2nd Floor Slab with open stairwell cutout on right side (z = stairStartZ .. stairStartZ + b.faceDir * 5.2)
      const mainSlabW = b.w - 2.2;
      addBox(leftX + mainSlabW / 2, slabY2, b.z, mainSlabW, slabT, b.d, trimMat, true);
      // Landing slab at top of Flight 1 (front-right corner)
      const landingD = 3.2;
      const landingZ = frontZ - b.faceDir * (landingD / 2);
      addBox(rightX - 1.1, slabY2, landingZ, 2.2, slabT, landingD, trimMat, true);

      // 2nd Floor Front Balcony (accessible through 2nd floor doorway!)
      const balD = 1.85;
      const balZ = frontZ + b.faceDir * (balD / 2);
      addBox(b.x, slabY2, balZ, b.w - 0.6, slabT, balD, trimMat, true);
      const railMat = b.style === 'jaipur-haveli' || b.style === 'step-terrace' ? jaaliMat : railGlassMat;
      addBox(b.x, topY2 + 0.48, frontZ + b.faceDir * (balD - 0.08), b.w - 0.8, 0.92, 0.08, railMat, true);
      for (const side of [-1, 1]) {
        addBox(b.x + side * ((b.w - 0.8) / 2), topY2 + 0.48, balZ, 0.08, 0.92, balD, steelRailMat, true);
      }

      // Build Level 2 Walls
      const isStepped = b.style === 'step-terrace';
      buildStoreyWalls(topY2, floorH, false, isStepped ? 0.82 : 1, isStepped ? -b.faceDir * 0.9 : 0);

      // Flight 2 (Floor 2 -> Floor 3 / Rooftop) on LEFT interior side
      const stair2X = leftX + wallT + 0.95;
      const stair2StartZ = backZ + b.faceDir * 1.6;
      addStairFlight(stair2X, topY2, stair2StartZ, b.faceDir, floorH + slabT, 1.5);

      const slabY3 = topY2 + floorH + slabT / 2;
      const topY3 = topY2 + floorH + slabT;

      // 3rd Floor / Rooftop Slab with open stairwell cutout on left side
      const roofMainW = b.w - 2.2;
      addBox(rightX - roofMainW / 2, slabY3, b.z, roofMainW, slabT, b.d, trimMat, true);
      addBox(leftX + 1.1, slabY3, landingZ, 2.2, slabT, landingD, trimMat, true);

      if (b.storeys === 3) {
        // 3rd Floor Front Balcony
        addBox(b.x, slabY3, balZ, b.w - 0.6, slabT, balD, trimMat, true);
        addBox(b.x, topY3 + 0.48, frontZ + b.faceDir * (balD - 0.08), b.w - 0.8, 0.92, 0.08, railMat, true);

        // 3rd Storey Enclosed Penthouse / Apartment Level
        buildStoreyWalls(topY3, floorH, false, isStepped ? 0.68 : 0.86, isStepped ? -b.faceDir * 1.4 : 0);

        // Flight 3 up to the 3rd-floor Rooftop Terrace
        const stair3X = rightX - wallT - 0.95;
        addStairFlight(stair3X, topY3, stair2StartZ, b.faceDir, floorH + slabT, 1.45);

        const slabY4 = topY3 + floorH + slabT / 2;
        const topY4 = topY3 + floorH + slabT;
        addBox(leftX + roofMainW / 2, slabY4, b.z, roofMainW, slabT, b.d * 0.86, trimMat, true);
        addBox(rightX - 1.1, slabY4, landingZ - b.faceDir * 0.8, 2.2, slabT, landingD, trimMat, true);

        // Rooftop Parapet Railings (topY4)
        const rZFront = b.z + b.faceDir * (b.d * 0.43);
        const rZBack = b.z - b.faceDir * (b.d * 0.43);
        addBox(b.x, topY4 + 0.48, rZFront, b.w - 0.4, 0.92, 0.16, trimMat, true);
        addBox(b.x, topY4 + 0.48, rZBack, b.w - 0.4, 0.92, 0.16, trimMat, true);
        for (const sx of [leftX + 0.25, rightX - 0.25]) {
          addBox(sx, topY4 + 0.48, b.z, 0.16, 0.92, b.d * 0.86, trimMat, true);
        }
        // Rooftop Syntex Water Tank
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 1.2, 12), tankMat);
        tank.position.set(b.x - 3.5, topY4 + 0.6, rZBack + b.faceDir * 1.2);
        tank.castShadow = true;
        houseGroup.add(tank);
      } else {
        // 2-Storey Rooftop Terrace Parapets & Style Crown (topY3)
        addBox(b.x, topY3 + 0.48, frontZ - 0.12 * b.faceDir, b.w - 0.2, 0.92, 0.18, railMat, true);
        addBox(b.x, topY3 + 0.48, backZ + 0.12 * b.faceDir, b.w - 0.2, 0.92, 0.18, trimMat, true);
        for (const sx of [leftX + 0.15, rightX - 0.15]) {
          addBox(sx, topY3 + 0.48, b.z, 0.18, 0.92, b.d - 0.2, trimMat, true);
        }

        if (b.style === 'veranda-bungalow') {
          // Terracotta pitched canopy over rear half of rooftop
          const roofCanopy = new THREE.Mesh(new THREE.ConeGeometry(4.2, 1.8, 4), terracottaMat);
          roofCanopy.rotation.y = Math.PI / 4;
          roofCanopy.position.set(b.x + 1.5, topY3 + 2.8, backZ + b.faceDir * 3.0);
          roofCanopy.castShadow = true;
          houseGroup.add(roofCanopy);
          for (const px of [-1.8, 4.8]) {
            for (const pz of [1.2, 4.8]) {
              addBox(b.x + px, topY3 + 1.1, backZ + b.faceDir * pz, 0.24, 2.2, 0.24, teakMat, false);
            }
          }
        } else if (b.style === 'jaipur-haveli') {
          // Rooftop Jaipur Chhatri Dome Pavilion
          const cx = b.x + 2.5;
          const cz = backZ + b.faceDir * 3.0;
          for (let k = 0; k < 4; k++) {
            const ang = (k * Math.PI) / 2 + Math.PI / 4;
            addBox(cx + Math.cos(ang) * 1.1, topY3 + 1.1, cz + Math.sin(ang) * 1.1, 0.2, 2.2, 0.2, trimMat, false);
          }
          const cDome = new THREE.Mesh(
            new THREE.SphereGeometry(1.5, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.6),
            wallMat,
          );
          cDome.position.set(cx, topY3 + 2.25, cz);
          cDome.castShadow = true;
          houseGroup.add(cDome);
        } else {
          // Modern rooftop timber pergola + water tank
          for (let px = -3; px <= 3; px += 1.5) {
            addBox(b.x + px, topY3 + 2.3, backZ + b.faceDir * 2.5, 0.14, 0.14, 3.6, teakMat, false);
          }
          const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.68, 1.15, 12), tankMat);
          tank.position.set(rightX - 1.6, topY3 + 0.58, backZ + b.faceDir * 1.5);
          tank.castShadow = true;
          houseGroup.add(tank);
        }
      }

      this.destructibles.push({
        id: `house-${hIdx}`,
        name: b.label,
        mesh: houseGroup,
        bodies: houseBodies,
        cx: b.x,
        cz: b.z,
        radius: Math.max(b.w, b.d) * 0.58,
        color: new THREE.Color(b.wall).getHex(),
        destroyed: false,
      });
    }
  }

  private buildTreesAndLamps(): void {
    const planterMat = new THREE.MeshStandardMaterial({ color: 0x9c8c79, roughness: 0.88 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x434a54, metalness: 0.65, roughness: 0.35 });

    const treeCoords: Array<[number, number]> = [
      [-14, -22], [14, -22], [-14, -38], [14, -38],
      [-20, 22], [20, 22], [-68, 22], [68, 22],
      [-68, -14], [68, -14], [-14, 52], [14, 52],
      [-14, 78], [14, 78], [-68, 68], [68, 68],
      [-24, 24], [24, 24], [-22, 4], [22, 4],
      // Outer Ring & expanded zone destructible trees
      [-164, -100], [-164, -40], [-164, 50], [-164, 100],
      [-115, -155], [-45, -155], [45, -155], [115, -155],
      [-115, 155], [-45, 155], [45, 155], [95, 155],
      [164, -140], [164, -70], [164, 145],
    ];

    // Planters stay as street furniture; the trees themselves now come from
    // the low-poly pony GLB (spawnPonyTrees below) — procedural trunks and
    // dodecahedron canopies are gone.
    for (const [x, z] of treeCoords) {
      const planter = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.25, 0.26, 10), planterMat);
      planter.position.set(x, 0.13, z);
      planter.receiveShadow = true;
      this.group.add(planter);
    }

    // Roadside pony trees down both verges of the main streets.
    const roadside: Array<[number, number]> = [];
    for (let x = -160; x <= 160; x += 20) {
      if (Math.abs(x) < 16) continue; // main crossroads
      if (x >= 22 && x <= 72) continue; // neighborhood plots
      roadside.push([x, -1], [x, 29]);
    }
    for (let z = -150; z <= 150; z += 20) {
      if (Math.abs(z - 14) < 16) continue; // main crossroads
      if (z >= -95 && z <= -11) continue; // Taj forecourt
      if (z >= -114 && z <= -94) continue; // z=-104 avenue
      if (z >= 86 && z <= 106) continue; // z=96 avenue
      if (Math.abs(z - 29) < 6 || Math.abs(z + 1) < 6) continue; // clear of the cross rows
      roadside.push([-15.5, z], [15.5, z]);
    }
    // keep a healthy gap from the grove and from each other
    const occupied: Array<[number, number]> = [...treeCoords];
    const safeRoadside: Array<[number, number]> = [];
    for (const [x, z] of roadside) {
      if (occupied.some(([px, pz]) => Math.hypot(x - px, z - pz) < 9)) continue;
      occupied.push([x, z]);
      safeRoadside.push([x, z]);
    }

    const treeSpots = [
      ...treeCoords.map(([x, z], i) => ({ x, z, id: `tree-${i}`, name: `Tree #${i + 1}`, color: 0x2b6e32 })),
      ...safeRoadside.map(([x, z], i) => ({ x, z, id: `road-tree-${i}`, name: `Roadside Tree #${i + 1}`, color: 0x3f7d34 })),
      // extra grove corners from the original GLB scatter
      ...([
        [-20, -27], [20, -43], [-27, 27], [70, 28], [-70, -19],
        [-20, 57], [20, 83], [-160, -105], [51, -160], [155, 140],
      ] as Array<[number, number]>).map(([x, z], i) => ({
        x, z, id: `glb-tree-${i}`, name: `Wild Tree #${i + 1}`, color: 0x3f7d34,
      })),
    ];
    this.spawnPonyTrees(treeSpots, this.group);

    const lampCoords: Array<[number, number, number]> = [
      [-8.5, 28, 1], [8.5, 28, -1], [-8.5, 56, 1], [8.5, 56, -1],
      [-8.5, 84, 1], [8.5, 84, -1],
      [-26, 7.2, 0], [26, 7.2, 0], [-54, 7.2, 0], [54, 7.2, 0],
      [-26, 20.8, 0], [26, 20.8, 0], [-54, 20.8, 0], [54, 20.8, 0],
    ];

    for (let lIdx = 0; lIdx < lampCoords.length; lIdx++) {
      const [x, z, armDir] = lampCoords[lIdx];
      const lampGroup = new THREE.Group();
      this.group.add(lampGroup);

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 5.6, 10), poleMat);
      pole.position.set(x, 2.8, z);
      pole.castShadow = true;
      lampGroup.add(pole);

      const armX = armDir !== 0 ? x + armDir * 0.75 : x;
      const armZ = armDir === 0 ? z + (z < 14 ? 0.75 : -0.75) : z;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(armDir !== 0 ? 1.5 : 0.14, 0.12, armDir === 0 ? 1.5 : 0.14), poleMat);
      arm.position.set((x + armX) / 2, 5.55, (z + armZ) / 2);
      lampGroup.add(arm);

      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.28), this.lampBulbMat);
      bulb.position.set(armX, 5.46, armZ);
      lampGroup.add(bulb);

      const lampBody = this.physics.addStaticBox(x, 2.8, z, 0.35, 5.6, 0.35);
      this.destructibles.push({
        id: `street-lamp-${lIdx}`,
        name: `Street Lamp #${lIdx + 1}`,
        mesh: lampGroup,
        bodies: [lampBody],
        cx: x,
        cz: z,
        radius: 1.4,
        color: 0x475569,
        destroyed: false,
      });
    }
  }

  private buildHelipad(): void {
    const pad = new THREE.Group();
    pad.position.set(58, 0.06, 110);

    const concrete = new THREE.Mesh(
      new THREE.CylinderGeometry(6.8, 7.0, 0.12, 32),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.9 }),
    );
    concrete.receiveShadow = true;
    pad.add(concrete);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.2, 5.7, 32),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.065;
    pad.add(ring);

    const hMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const barGeo = new THREE.PlaneGeometry(0.65, 4.2);
    for (const sx of [-1.25, 1.25]) {
      const bar = new THREE.Mesh(barGeo, hMat);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(sx, 0.068, 0);
      pad.add(bar);
    }
    const cross = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.65), hMat);
    cross.rotation.x = -Math.PI / 2;
    cross.position.y = 0.068;
    pad.add(cross);

    this.group.add(pad);
  }

  /**
   * Expanded outer-ring skyscrapers & 2nd Rooftop Helipad on the NW Skyscraper (-140, -140).
   */
  private buildExpandedCityAndRooftopHelipad(): void {
    const towerConcreteMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.78, metalness: 0.12 }),
      'stone',
    );
    const towerGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f2942,
      roughness: 0.14,
      metalness: 0.65,
      clearcoat: 0.9,
    });
    const trimGoldMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      roughness: 0.35,
      metalness: 0.6,
    });

    // 1. Tall NW Skyscraper with 2nd Rooftop Helipad at (-140, -140), height 36m
    const hx = -140;
    const hz = -140;
    const towerH = 36;
    const towerW = 22;
    const towerD = 22;

    const towerGroup = new THREE.Group();
    const nwBodies: RAPIER.RigidBody[] = [];
    const core = new THREE.Mesh(new THREE.BoxGeometry(towerW, towerH, towerD), towerConcreteMat);
    core.position.set(hx, towerH / 2, hz);
    core.castShadow = true;
    core.receiveShadow = true;
    towerGroup.add(core);
    nwBodies.push(this.physics.addStaticBox(hx, towerH / 2, hz, towerW, towerH, towerD));

    // Curtain-wall glass bands
    for (let fy = 5; fy < towerH - 2; fy += 5) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(towerW + 0.3, 2.8, towerD + 0.3), towerGlassMat);
      band.position.set(hx, fy, hz);
      towerGroup.add(band);
    }

    // Roof parapet trim
    const parapet = new THREE.Mesh(new THREE.BoxGeometry(towerW + 0.6, 0.7, towerD + 0.6), trimGoldMat);
    parapet.position.set(hx, towerH + 0.35, hz);
    towerGroup.add(parapet);

    // 2nd Rooftop Helipad at (-140, 36.06, -140)
    const roofPad = new THREE.Group();
    roofPad.position.set(hx, towerH + 0.06, hz);

    const padSlab = new THREE.Mesh(
      new THREE.CylinderGeometry(7.2, 7.5, 0.14, 32),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.9 }),
    );
    padSlab.receiveShadow = true;
    roofPad.add(padSlab);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.3, 5.8, 32),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.08;
    roofPad.add(ring);

    const hMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    for (const sx of [-1.25, 1.25]) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 4.2), hMat);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(sx, 0.085, 0);
      roofPad.add(bar);
    }
    const cross = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.65), hMat);
    cross.rotation.x = -Math.PI / 2;
    cross.position.y = 0.085;
    roofPad.add(cross);

    const beaconMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    for (const [bx, bz] of [[-7.2, -7.2], [7.2, -7.2], [-7.2, 7.2], [7.2, 7.2]]) {
      const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.4), beaconMat);
      beacon.position.set(bx, 0.16, bz);
      roofPad.add(beacon);
    }

    towerGroup.add(roofPad);
    this.group.add(towerGroup);
    this.destructibles.push({
      id: 'nw-skyscraper',
      name: 'NW Helipad Skyscraper',
      mesh: towerGroup,
      bodies: nwBodies,
      cx: hx,
      cz: hz,
      radius: 15,
      color: 0x0f2942,
      destroyed: false,
    });

    // 2. Additional outer-district skyscrapers (safely inside outer quadrants, clear of roads)
    const outerTowers: Array<[number, number, number, number, number, number]> = [
      [-140, 140, 20, 26, 20, 0x1e3a5f],
      [42, -142, 22, 22, 18, 0x334155],
      [-42, 142, 22, 24, 18, 0x1e293b],
      [140, -142, 20, 28, 20, 0x0f3b4c],
    ];
    for (let oIdx = 0; oIdx < outerTowers.length; oIdx++) {
      const [tx, tz, tw, th, td, glassColor] = outerTowers[oIdx];
      const oGroup = new THREE.Group();
      this.group.add(oGroup);

      const bldg = new THREE.Mesh(new THREE.BoxGeometry(tw, th, td), towerConcreteMat);
      bldg.position.set(tx, th / 2, tz);
      bldg.castShadow = true;
      bldg.receiveShadow = true;
      oGroup.add(bldg);
      const oBody = this.physics.addStaticBox(tx, th / 2, tz, tw, th, td);

      const glassMat = new THREE.MeshPhysicalMaterial({
        color: glassColor,
        roughness: 0.18,
        metalness: 0.6,
        clearcoat: 0.85,
      });
      for (let fy = 4; fy < th - 1.5; fy += 4.5) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.25, 2.3, td + 0.25), glassMat);
        band.position.set(tx, fy, tz);
        oGroup.add(band);
      }

      this.destructibles.push({
        id: `outer-tower-${oIdx}`,
        name: `City Skyscraper #${oIdx + 1}`,
        mesh: oGroup,
        bodies: [oBody],
        cx: tx,
        cz: tz,
        radius: 14,
        color: glassColor,
        destroyed: false,
      });
    }
  }

  /**
   * Taj Mahal Palace Hotel (Mumbai Marine Drive style) at (-156, 56), facing West (-X) toward the sea.
   */
  private buildTajHotel(): void {
    const cx = -156;
    const cz = 56;
    const hotelGroup = new THREE.Group();
    this.group.add(hotelGroup);
    const bodies: RAPIER.RigidBody[] = [];

    const stoneMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xe7d8c3, roughness: 0.72, metalness: 0.08 }),
      'stone',
    );
    const terracottaMat = new THREE.MeshStandardMaterial({
      color: 0xa63429,
      roughness: 0.48,
      metalness: 0.14,
    });
    const trimCreamMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xf8f1e5, roughness: 0.55, metalness: 0.08 }),
      'stone',
    );
    const windowMat = new THREE.MeshPhysicalMaterial({
      color: 0x1e3a5f,
      roughness: 0.14,
      metalness: 0.55,
      clearcoat: 0.85,
    });
    const warmGlowMat = new THREE.MeshBasicMaterial({ color: 0xfde68a });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.28, metalness: 0.85 });

    // Ground promenade plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(24, 1.2, 42), trimCreamMat);
    plinth.position.set(cx, 0.6, cz);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    hotelGroup.add(plinth);
    bodies.push(this.physics.addStaticBox(cx, 0.6, cz, 24, 1.2, 42));

    // Main heritage palace facade block (width X=18, height Y=15, length Z=38)
    const mainH = 15;
    const mainBlock = new THREE.Mesh(new THREE.BoxGeometry(18, mainH, 38), stoneMat);
    mainBlock.position.set(cx, 1.2 + mainH / 2, cz);
    mainBlock.castShadow = true;
    mainBlock.receiveShadow = true;
    hotelGroup.add(mainBlock);
    bodies.push(this.physics.addStaticBox(cx, 1.2 + mainH / 2, cz, 18, mainH, 38));

    // Horizontal arched balcony bands along 3 storeys
    for (const fy of [4.2, 8.2, 12.2]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(18.5, 0.55, 38.5), trimCreamMat);
      band.position.set(cx, fy, cz);
      hotelGroup.add(band);

      // Arched window bays along West (sea-facing) and East sides
      for (let dz = -15; dz <= 15; dz += 5) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(18.65, 2.1, 2.2), windowMat);
        win.position.set(cx, fy + 1.5, cz + dz);
        hotelGroup.add(win);
      }
    }

    // Sloped terracotta cornice roof
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(19.2, 1.1, 39.2), terracottaMat);
    cornice.position.set(cx, 16.75, cz);
    cornice.castShadow = true;
    hotelGroup.add(cornice);

    // Iconic central red ribbed dome & drum
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.6, 4.2, 24), trimCreamMat);
    drum.position.set(cx, 19.4, cz);
    drum.castShadow = true;
    hotelGroup.add(drum);

    const centralDome = new THREE.Mesh(
      new THREE.SphereGeometry(5.3, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.58),
      terracottaMat,
    );
    centralDome.position.set(cx, 21.3, cz);
    centralDome.castShadow = true;
    hotelGroup.add(centralDome);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.32, 3.2, 12), goldMat);
    spire.position.set(cx, 27.6, cz);
    hotelGroup.add(spire);
    bodies.push(this.physics.addStaticBox(cx, 22, cz, 10.5, 10, 10.5));

    // Corner chhatri turrets on all 4 corners
    for (const [dx, dz] of [[-7.2, -16.5], [7.2, -16.5], [-7.2, 16.5], [7.2, 16.5]]) {
      const turretBase = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.3, 3.6, 14), trimCreamMat);
      turretBase.position.set(cx + dx, 18.8, cz + dz);
      hotelGroup.add(turretBase);
      const turretDome = new THREE.Mesh(
        new THREE.SphereGeometry(2.2, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
        terracottaMat,
      );
      turretDome.position.set(cx + dx, 20.5, cz + dz);
      hotelGroup.add(turretDome);
    }

    // Sea-facing grand portico canopy on West (-X) side
    const portico = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.7, 10), trimCreamMat);
    portico.position.set(cx - 11.2, 5.2, cz);
    portico.castShadow = true;
    hotelGroup.add(portico);
    for (const pz of [cz - 4.2, cz + 4.2]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 4.2, 12), trimCreamMat);
      col.position.set(cx - 12.8, 3.1, pz);
      hotelGroup.add(col);
      bodies.push(this.physics.addStaticBox(cx - 12.8, 3.1, pz, 1.0, 4.2, 1.0));
    }

    // Warm entrance lantern glow
    const entranceLight = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.4, 6.2), warmGlowMat);
    entranceLight.position.set(cx - 9.05, 3.0, cz);
    hotelGroup.add(entranceLight);

    this.destructibles.push({
      id: 'taj-hotel',
      name: 'Taj Mahal Palace Hotel',
      mesh: hotelGroup,
      bodies,
      cx,
      cz,
      radius: 24,
      color: 0xa63429,
      destroyed: false,
    });
  }

  /**
   * Twin Towers (44m glass-and-steel skyscrapers with elevated skybridge) at (-42, -152) and (-42, -124).
   */
  private buildTwinTowers(): void {
    const twinGroup = new THREE.Group();
    this.group.add(twinGroup);
    const bodies: RAPIER.RigidBody[] = [];

    const steelMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.65 }),
      'stone',
    );
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0c2d48,
      roughness: 0.12,
      metalness: 0.75,
      clearcoat: 0.95,
    });
    const goldTrimMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      roughness: 0.3,
      metalness: 0.8,
    });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

    const tx = -42;
    const towerZPositions = [-152, -124];
    const baseW = 16;
    const baseD = 16;
    const mainH = 38;

    // Shared 2-level podium base
    const podium = new THREE.Mesh(new THREE.BoxGeometry(19, 3.2, 48), steelMat);
    podium.position.set(tx, 1.6, -138);
    podium.castShadow = true;
    podium.receiveShadow = true;
    twinGroup.add(podium);
    bodies.push(this.physics.addStaticBox(tx, 1.6, -138, 19, 3.2, 48));

    for (const tz of towerZPositions) {
      // Lower & mid tower shaft
      const shaft = new THREE.Mesh(new THREE.BoxGeometry(baseW, mainH, baseD), glassMat);
      shaft.position.set(tx, 3.2 + mainH / 2, tz);
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      twinGroup.add(shaft);
      bodies.push(this.physics.addStaticBox(tx, 3.2 + mainH / 2, tz, baseW, mainH, baseD));

      // Structural steel mullion rings every 4.5m
      for (let fy = 6.5; fy < 40; fy += 4.5) {
        const ring = new THREE.Mesh(new THREE.BoxGeometry(baseW + 0.4, 0.5, baseD + 0.4), steelMat);
        ring.position.set(tx, fy, tz);
        twinGroup.add(ring);
      }

      // Setback upper crown (41.2m -> 47.2m)
      const crown = new THREE.Mesh(new THREE.BoxGeometry(11.5, 6.0, 11.5), steelMat);
      crown.position.set(tx, 44.2, tz);
      crown.castShadow = true;
      twinGroup.add(crown);
      bodies.push(this.physics.addStaticBox(tx, 44.2, tz, 11.5, 6.0, 11.5));

      const crownBand = new THREE.Mesh(new THREE.BoxGeometry(12.0, 0.7, 12.0), goldTrimMat);
      crownBand.position.set(tx, 47.3, tz);
      twinGroup.add(crownBand);

      // Spire & aviation warning beacon
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.65, 8.5, 10), steelMat);
      spire.position.set(tx, 51.8, tz);
      twinGroup.add(spire);

      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), beaconMat);
      beacon.position.set(tx, 56.2, tz);
      twinGroup.add(beacon);
    }

    // Elevated Skybridge connecting Tower A (-152) and Tower B (-124) at y = 26m
    const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(7.2, 3.4, 14), glassMat);
    bridgeDeck.position.set(tx, 26, -138);
    bridgeDeck.castShadow = true;
    twinGroup.add(bridgeDeck);
    bodies.push(this.physics.addStaticBox(tx, 26, -138, 7.2, 3.4, 14));

    const bridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.45, 14.4), goldTrimMat);
    bridgeRoof.position.set(tx, 27.9, -138);
    twinGroup.add(bridgeRoof);

    this.destructibles.push({
      id: 'twin-towers',
      name: 'Twin Towers',
      mesh: twinGroup,
      bodies,
      cx: tx,
      cz: -138,
      radius: 26,
      color: 0x0c2d48,
      destroyed: false,
    });
  }

  private buildRajasthanTharDesert(): void {
    const desertGroup = new THREE.Group();
    this.group.add(desertGroup);

    // 1. Golden Thar Desert sand ground planes.
    //
    // The old patches sat at y=0.015 on the grass with straight overlaps
    // between neighbours, which z-fought (shimmering sand-on-grass) at range.
    // Now: every patch butts exactly against the next (zero overlaps), sits at
    // y=0.022 below the roads (0.045), and uses a polygon offset so it always
    // depth-wins over the grass plane no matter how far the camera is.
    const sandMat = surfaceMaterial(this.sandMaps, {
      repeatX: 1,
      repeatY: 1,
      roughness: 0.98,
      envMapIntensity: 0.5,
      normalScale: 0.85,
    });
    sandMat.polygonOffset = true;
    sandMat.polygonOffsetFactor = -1;
    sandMat.polygonOffsetUnits = -1;
    for (const tex of [sandMat.map, sandMat.normalMap, sandMat.roughnessMap]) {
      if (tex) tex.anisotropy = 4;
    }

    const scaleUv = (geo: THREE.BufferGeometry, rx: number, ry: number) => {
      const uv = geo.getAttribute('uv');
      if (!uv) return;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
      }
    };

    const addSandPatch = (cx: number, cz: number, w: number, d: number) => {
      const geo = new THREE.PlaneGeometry(w, d);
      scaleUv(geo, Math.max(1, w / 15), Math.max(1, d / 15));
      const patch = new THREE.Mesh(geo, sandMat);
      patch.rotation.x = -Math.PI / 2;
      patch.position.set(cx, 0.022, cz);
      patch.receiveShadow = true;
      patch.castShadow = false;
      desertGroup.add(patch);
    };

    // Four patches, edge-to-edge: no overlap, no thin grass slivers left
    // between the sand and the surrounding ring/desert roads.
    // North: x ±352, z -352..-188 (meets Heritage Ring at z=-352 & North Ring at -188)
    addSandPatch(0, -270, 704, 164);
    // South: x -352..122, z 188..352 (meets South Ring at z=188 & Heritage at 352)
    addSandPatch(-115, 270, 474, 164);
    // West: x -352..-233, z -188..188 (meets Marine Drive sea road at x=-233)
    addSandPatch(-292.5, 0, 119, 376);
    // East: split around z = -20..180 so the Puddled Cobblestone Motor Plaza has zero overlap
    addSandPatch(270, -104, 164, 168);
    addSandPatch(270, 266, 164, 172);

    // 2. Sculpted Golden Sand Dunes — tall ridges that never swallow the road.
    const duneGeo = new THREE.SphereGeometry(1, 16, 10);
    scaleUv(duneGeo, 4, 3);
    // Road corridors as infinite lines [axis, fixed, halfWidth + margin].
    // Each dune is auto-shoved off these so no dune ever covers the asphalt.
    const roadCorridors: Array<['x' | 'z', number, number]> = [
      ['x', -300, 11], // Thar Desert Highway
      ['x', 300, 11], // South Desert Highway
      ['x', 14, 11], // Main avenue / East Desert Boulevard
      ['x', -180, 12], ['x', 180, 12], // Outer Ring
      ['x', -360, 12], ['x', 360, 12], // Heritage Ring
      ['x', -236, 10], ['x', -215, 10], ['x', 202, 10], // POI boulevards
      ['z', 0, 11], // India Gate avenue / radials
      ['z', -240, 10], ['z', 240, 10], // Desert links
      ['z', -260, 10], ['z', 260, 10], // Hawa Mahal / Charminar spurs
      ['z', -180, 12], ['z', 180, 12], ['z', -360, 12], ['z', 360, 12], // rings N-S
    ];
    const clearOfRoads = (x: number, z: number, rx: number, rz: number): boolean =>
      roadCorridors.every(([axis, fixed, hw]) =>
        axis === 'x' ? Math.abs(z - fixed) >= hw + rz : Math.abs(x - fixed) >= hw + rx,
      );
    const shoveOffRoads = (d: [number, number, number, number, number, number]): void => {
      const rx = d[2] / 2;
      const rz = d[4] / 2;
      for (let i = 0; i < 8 && !clearOfRoads(d[0], d[1], rx, rz); i++) {
        for (const [axis, fixed, hw] of roadCorridors) {
          if (axis === 'x') {
            if (Math.abs(d[1] - fixed) < hw + rz + 3) {
              d[1] = fixed + Math.sign(d[1] - fixed || 1) * (hw + rz + 3);
            }
          } else if (Math.abs(d[0] - fixed) < hw + rx + 3) {
            d[0] = fixed + Math.sign(d[0] - fixed || 1) * (hw + rx + 3);
          }
        }
      }
    };
    const dunes: Array<[number, number, number, number, number, number]> = [
      // [x, z, sx, sy, sz, rotY] — in-patch ridges (sy ~2× the old dunes)
      [-315, -310, 38, 7.4, 24, 0.3],
      [-185, -275, 44, 8.5, 26, -0.25],
      [-30, -285, 42, 8.0, 25, 0.15],
      [45, -265, 34, 6.4, 22, -0.4],
      [185, -280, 40, 7.8, 26, 0.35],
      [315, -305, 36, 7.0, 24, -0.2],
      [-288, -120, 28, 6.0, 38, 0.1],
      [-286, 95, 26, 5.6, 34, -0.15],
      [-275, 235, 36, 7.0, 24, 0.45],
      [-160, 278, 42, 8.2, 26, -0.2],
      [-45, 270, 38, 6.8, 24, 0.25],
      [55, 282, 34, 6.4, 22, -0.35],
      [265, -90, 32, 6.4, 28, 0.2],
      [325, 315, 38, 7.6, 24, 0.3],
      // New dramatic ridges
      [-140, -330, 50, 11, 30, 0.2],
      [95, -338, 46, 10, 28, -0.3],
      [-330, -215, 40, 9, 34, 0.15],
      [150, -330, 44, 10, 26, -0.2],
      [330, -55, 40, 9, 44, 0.1],
      [-330, 55, 38, 9, 40, -0.1],
      [-60, 332, 48, 11, 30, 0.25],
      [62, 248, 42, 10, 28, -0.15],
      [-205, 245, 44, 10, 30, 0.3],
      [120, -240, 36, 8, 24, 0.2],
      // Backdrop ridges along the boundary walls (outside the heritage ring)
      [-320, -412, 80, 13, 40, 0.1],
      [-80, -418, 90, 15, 44, -0.15],
      [160, -412, 84, 14, 42, 0.2],
      [-415, -150, 44, 12, 80, 0.1],
      [-418, 130, 44, 13, 84, -0.1],
      [415, -140, 44, 12, 78, -0.1],
      [418, 150, 44, 13, 84, 0.1],
      [-300, 414, 84, 14, 42, 0.15],
      [-40, 418, 92, 15, 44, -0.2],
      [240, 414, 78, 13, 40, 0.1],
    ];
    for (const d of dunes) {
      shoveOffRoads(d);
      const [dx, dz, sx, sy, sz, rotY] = d;
      const dune = new THREE.Mesh(duneGeo, sandMat);
      dune.scale.set(sx, sy, sz);
      dune.rotation.y = rotY;
      dune.position.set(dx, -sy * 0.44, dz);
      dune.receiveShadow = true;
      dune.castShadow = false;
      desertGroup.add(dune);
    }

    // 2b. Raised desert-road embankments: dark deck sides, sand slopes down
    // to the patches, end wedges where a segment is open, and physics boxes
    // so players/cars ride on top instead of sinking through the deck.
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x272c35, roughness: 0.95 });
    const makeQuad = (
      p: Array<[number, number, number]>,
      uRep: number,
      vRep: number,
    ): THREE.BufferGeometry => {
      const g = new THREE.BufferGeometry();
      g.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([...p[0], ...p[1], ...p[2], ...p[0], ...p[2], ...p[3]]),
          3,
        ),
      );
      g.setAttribute(
        'uv',
        new THREE.BufferAttribute(
          new Float32Array([0, 0, uRep, 0, uRep, vRep, 0, 0, uRep, vRep, 0, vRep]),
          2,
        ),
      );
      g.computeVertexNormals();
      return g;
    };
    // Does another raised segment butt against this world-space end point?
    // (Two raised roads joining at the same deck height need no end wedge.)
    const endsButtJoint = (
      seg: { cx: number; cz: number; w: number; len: number; rotY: number },
      ex: number,
      ez: number,
    ): boolean =>
      this.desertRoadSegs.some((o) => {
        if (o === seg) return false;
        const dx = ex - o.cx;
        const dz = ez - o.cz;
        const along = Math.abs(dx * Math.sin(o.rotY) + dz * Math.cos(o.rotY));
        const perp = Math.abs(dx * Math.cos(o.rotY) - dz * Math.sin(o.rotY));
        return along <= o.len / 2 + 1 && perp <= o.w / 2 + 1;
      });

    const RUN = 1.9; // horizontal run of the sand slope
    const BASE_Y = 0.022; // sand patch height
    for (const seg of this.desertRoadSegs) {
      const g = new THREE.Group();
      g.position.set(seg.cx, 0, seg.cz);
      g.rotation.y = seg.rotY;
      const hw = seg.w / 2;
      const hl = seg.len / 2;
      const vRep = Math.max(1, seg.len / 15);

      // Deck skirt (visible asphalt edge) + matching physics box.
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(seg.w, DESERT_ROAD_Y, seg.len), deckMat);
      skirt.position.y = DESERT_ROAD_Y / 2;
      skirt.receiveShadow = true;
      g.add(skirt);
      this.physics.addStaticBoxYaw(
        seg.cx,
        DESERT_ROAD_Y / 2,
        seg.cz,
        seg.w,
        DESERT_ROAD_Y,
        seg.len,
        seg.rotY,
      );

      // Side sand slopes: top edge meets the deck rim, bottom on the sand.
      const sideQuads = [
        makeQuad(
          [
            [hw, DESERT_ROAD_Y, -hl],
            [hw, DESERT_ROAD_Y, hl],
            [hw + RUN, BASE_Y, hl],
            [hw + RUN, BASE_Y, -hl],
          ],
          Math.max(1, RUN / 15),
          vRep,
        ),
        makeQuad(
          [
            [-hw, DESERT_ROAD_Y, hl],
            [-hw, DESERT_ROAD_Y, -hl],
            [-hw - RUN, BASE_Y, -hl],
            [-hw - RUN, BASE_Y, hl],
          ],
          Math.max(1, RUN / 15),
          vRep,
        ),
      ];
      for (const geo of sideQuads) {
        const m = new THREE.Mesh(geo, sandMat);
        m.receiveShadow = true;
        g.add(m);
      }

      // End wedges — only on open ends (no raised road butting this one).
      const sin = Math.sin(seg.rotY);
      const cos = Math.cos(seg.rotY);
      const openPlus = !endsButtJoint(seg, seg.cx + sin * hl, seg.cz + cos * hl);
      const openMinus = !endsButtJoint(seg, seg.cx - sin * hl, seg.cz - cos * hl);
      const uRep = Math.max(1, seg.w / 15);
      if (openPlus) {
        const wedge = new THREE.Mesh(
          makeQuad(
            [
              [-hw, DESERT_ROAD_Y, hl],
              [-hw, BASE_Y, hl + RUN],
              [hw, BASE_Y, hl + RUN],
              [hw, DESERT_ROAD_Y, hl],
            ],
            uRep,
            Math.max(1, RUN / 15),
          ),
          sandMat,
        );
        wedge.receiveShadow = true;
        g.add(wedge);
      }
      if (openMinus) {
        const wedge = new THREE.Mesh(
          makeQuad(
            [
              [hw, DESERT_ROAD_Y, -hl],
              [hw, BASE_Y, -hl - RUN],
              [-hw, BASE_Y, -hl - RUN],
              [-hw, DESERT_ROAD_Y, -hl],
            ],
            uRep,
            Math.max(1, RUN / 15),
          ),
          sandMat,
        );
        wedge.receiveShadow = true;
        g.add(wedge);
      }

      desertGroup.add(g);
    }

    // 3. Rajasthan Sandstone Fort Gates (Pol) & Haveli
    const sandstoneMat = wetTag(
      new THREE.MeshStandardMaterial({
        color: 0xd69a5c,
        roughness: 0.86,
        bumpMap: this.stoneBump,
        bumpScale: 0.04,
      }),
      'stone',
    );
    const terracottaTrimMat = wetTag(
      new THREE.MeshStandardMaterial({
        color: 0xb4532a,
        roughness: 0.82,
        bumpMap: this.stoneBump,
        bumpScale: 0.03,
      }),
      'stone',
    );
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xedd3a6, roughness: 0.65 });

    const addChhatri = (parent: THREE.Group, x: number, y: number, z: number) => {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.45, 0.4, 8), terracottaTrimMat);
      base.position.set(x, y + 0.2, z);
      parent.add(base);
      for (let i = 0; i < 4; i++) {
        const ang = (i * Math.PI) / 2 + Math.PI / 4;
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 1.9, 8), sandstoneMat);
        pillar.position.set(x + Math.cos(ang) * 0.95, y + 1.35, z + Math.sin(ang) * 0.95);
        parent.add(pillar);
      }
      const eaves = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.65, 0.22, 8), terracottaTrimMat);
      eaves.position.set(x, y + 2.35, z);
      parent.add(eaves);
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(1.1, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
        domeMat,
      );
      dome.position.set(x, y + 2.42, z);
      dome.castShadow = true;
      parent.add(dome);
    };

    const addFortGate = (cx: number, cz: number) => {
      const gate = new THREE.Group();
      desertGroup.add(gate);

      // Twin bastions flanking an 8.5m wide drivable archway
      for (const side of [-1, 1]) {
        const bx = cx + side * 6.4;
        const tower = new THREE.Mesh(new THREE.BoxGeometry(4.2, 8.6, 4.4), sandstoneMat);
        tower.position.set(bx, 4.3, cz);
        tower.castShadow = true;
        tower.receiveShadow = true;
        gate.add(tower);
        this.physics.addStaticBox(bx, 4.3, cz, 4.2, 8.6, 4.4);

        const trim = new THREE.Mesh(new THREE.BoxGeometry(4.45, 0.45, 4.65), terracottaTrimMat);
        trim.position.set(bx, 8.5, cz);
        gate.add(trim);

        addChhatri(gate, bx, 8.7, cz);
      }

      // Upper Jharokha gallery bridge above the open carriageway (y = 6.2..8.6)
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(8.6, 2.4, 3.6), sandstoneMat);
      bridge.position.set(cx, 7.4, cz);
      bridge.castShadow = true;
      bridge.receiveShadow = true;
      gate.add(bridge);
      this.physics.addStaticBox(cx, 7.4, cz, 8.6, 2.4, 3.6);

      // Crenellated kangura battlements across the top
      for (let kx = -7.5; kx <= 7.5; kx += 1.5) {
        const merlon = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.75, 0.6), terracottaTrimMat);
        merlon.position.set(cx + kx, 8.95, cz + 1.5);
        gate.add(merlon);
        const merlonBack = merlon.clone();
        merlonBack.position.z = cz - 1.5;
        gate.add(merlonBack);
      }
    };

    addFortGate(-90, -246);
    addFortGate(95, -246);

    // Rajasthan Sandstone Haveli in South-West Desert (-255, 262)
    const hx = -255;
    const hz = 262;
    const haveli = new THREE.Group();
    desertGroup.add(haveli);
    const haveliWings: Array<[number, number, number, number, number]> = [
      [0, -9, 20, 7.5, 4.2],  // Main rear wing
      [-8, 0, 4.2, 6.8, 14],  // West wing
      [8, 0, 4.2, 6.8, 14],   // East wing
    ];
    for (const [ox, oz, w, h, d] of haveliWings) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), sandstoneMat);
      wall.position.set(hx + ox, h / 2, hz + oz);
      wall.castShadow = true;
      wall.receiveShadow = true;
      haveli.add(wall);
      this.physics.addStaticBox(hx + ox, h / 2, hz + oz, w, h, d);

      const cornice = new THREE.Mesh(new THREE.BoxGeometry(w + 0.4, 0.4, d + 0.4), terracottaTrimMat);
      cornice.position.set(hx + ox, h + 0.15, hz + oz);
      haveli.add(cornice);
    }
    addChhatri(haveli, hx - 8, 7.2, hz - 9);
    addChhatri(haveli, hx + 8, 7.2, hz - 9);
    addChhatri(haveli, hx - 8, 7.0, hz + 5);
    addChhatri(haveli, hx + 8, 7.0, hz + 5);

    // 4. Desert Khejri / Acacia Trees (destructible — now pony GLB clones)
    const khejriCoords: Array<[number, number]> = [
      [-235, -230], [-145, -238], [-55, -235], [35, -235], [140, -238], [235, -230],
      [-295, -175], [-285, -45], [-290, 45], [-292, 165],
      [-225, 225], [-135, 232], [-65, 235], [25, 232],
      [230, -140], [235, -30], [230, 85], [235, 210],
    ];
    this.spawnPonyTrees(
      khejriCoords.map(([tx, tz], idx) => ({
        x: tx,
        z: tz,
        id: `desert-tree-${idx}`,
        name: `Desert Tree #${idx + 1}`,
        color: 0x5f7332,
      })),
      desertGroup,
      [4.5, 8],
    );
  }

  /**
   * Clone re-centered pony trees from low_poly_trees.glb at each spot.
   *
   * Holders + colliders + destructible entries are created SYNCHRONOUSLY so
   * GameApp's startup snapshot of `destructibles` sees them; the GLB clone
   * itself streams in async and drops into its holder.
   */
  private spawnPonyTrees(
    spots: Array<{ x: number; z: number; id: string; name: string; color: number }>,
    parent: THREE.Group,
    scaleRange: [number, number] = [6, 11],
  ): void {
    if (spots.length === 0) return;
    const holders: THREE.Group[] = [];
    for (const spot of spots) {
      const holder = new THREE.Group();
      holder.position.set(spot.x, 0, spot.z);
      parent.add(holder);
      holders.push(holder);
      const body = this.physics.addStaticBox(spot.x, 2.0, spot.z, 0.9, 4.0, 0.9);
      this.destructibles.push({
        id: spot.id,
        name: spot.name,
        mesh: holder,
        bodies: [body],
        cx: spot.x,
        cz: spot.z,
        radius: 1.8,
        color: spot.color,
        destroyed: false,
      });
    }
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/low_poly_trees.glb`)
      .then((gltf) => {
        const variants: THREE.Object3D[] = [];
        gltf.scene.traverse((o) => {
          if (/^tree_\d+$/.test(o.name)) variants.push(o);
        });
        if (variants.length === 0) return;
        const box = new THREE.Box3();
        for (let i = 0; i < holders.length; i++) {
          const clone = variants[Math.floor(Math.random() * variants.length)].clone(true);
          box.setFromObject(clone);
          const h = box.max.y - box.min.y;
          const target = scaleRange[0] + Math.random() * (scaleRange[1] - scaleRange[0]);
          if (h > 0.01) clone.scale.setScalar(target / h);
          clone.rotation.y = Math.random() * Math.PI * 2;
          clone.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
            }
          });
          holders[i].add(clone);
        }
      })
      .catch((err: unknown) => {
        console.warn('[world] low_poly_trees.glb failed to load:', err);
      });
  }

  /**
   * Newly added landmark models:
   *  - Old Peak House beside the Taj plaza (entrance toward the road, lit
   *    interior, deliberately wall-collider-free so you can walk straight in),
   *  - Free Fire Clock Tower in the Rajasthan desert north of the Thar
   *    Desert Highway (auto shaft collider + shadow hull),
   *  - avenue-street paving pieces — uniform scale only, never stretched.
   */
  private buildNewLandmarks(): void {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    // ---- Old Peak House — east of the Taj forecourt at (48, -50) ----------
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/peak_house.glb`)
      .then((gltf) => {
        const model = gltf.scene;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = true;
          m.receiveShadow = true;
        });
        // face the main road to the west, then sit the floor flush on y=0
        model.rotation.y = -Math.PI / 2;
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const centre = box.getCenter(new THREE.Vector3());
        model.position.set(48 - centre.x, -box.min.y, -50 - centre.z);
        this.group.add(model);
        // warm interior light so the inside is properly usable
        const lamp = new THREE.PointLight(0xffd9a0, 150, 40, 1.8);
        lamp.position.set(48, 4.5, -50);
        this.group.add(lamp);
      })
      .catch((err: unknown) => {
        console.warn('[world] peak_house.glb failed to load:', err);
      });

    // ---- Free Fire Clock Tower — Rajasthan desert, (-370, -385) -----------
    // footprint after the 0.5 fit ≈ 137×140 m: x -441..-299, z -455..-315 —
    // clear of Hawa Mahal, the desert trees, the ring road and the Thar
    // highway corridor at z=-300, and inside the out-of-map bounds.
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/clock_tower.glb`)
      .then((gltf) => {
        const model = gltf.scene;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = false; // 90k-vert shadow pass is too pricey
          m.receiveShadow = true;
        });
        model.scale.setScalar(0.5);
        model.updateMatrixWorld(true);
        let box = new THREE.Box3().setFromObject(model);
        const centre = box.getCenter(new THREE.Vector3());
        model.position.set(-370 - centre.x, -box.min.y, -385 - centre.z);
        this.group.add(model);

        // auto-collider + invisible shadow hull for the tower shaft (tallest mesh)
        box = new THREE.Box3().setFromObject(model);
        let tallest: THREE.Box3 | null = null;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const b = new THREE.Box3().setFromObject(m);
          if (!tallest || b.max.y > tallest.max.y) tallest = b;
        });
        if (tallest) {
          const t = tallest as THREE.Box3;
          const cx = (t.min.x + t.max.x) / 2;
          const cz = (t.min.z + t.max.z) / 2;
          const w = Math.max(2, t.max.x - t.min.x);
          const d = Math.max(2, t.max.z - t.min.z);
          const h = Math.max(2, t.max.y); // extend the shaft collider to the ground
          this.physics.addStaticBox(cx, h / 2, cz, w, h, d);
          const hull = new THREE.Mesh(
            new THREE.BoxGeometry(w, h, d),
            new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
          );
          hull.position.set(cx, h / 2, cz);
          hull.castShadow = true;
          this.group.add(hull);
        }
      })
      .catch((err: unknown) => {
        console.warn('[world] clock_tower.glb failed to load:', err);
      });

    // ---- Avenue-street paving (uniform scale only — never stretched) ------
    const roadSpots = [
      { x: 60, z: -70, s: 0.05 }, // peak-house forecourt drive
      { x: -370, z: -340, s: 0.09 }, // clock-tower plaza, meeting the Thar highway
    ];
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/road_avenue.glb`)
      .then((gltf) => {
        for (const spot of roadSpots) {
          const piece = gltf.scene.clone(true);
          piece.scale.setScalar(spot.s); // uniform — no stretching
          piece.position.set(spot.x, 0.02, spot.z); // road surface authored at model y=0
          piece.updateMatrixWorld(true);
          // re-centre XZ on the spot (y stays at surface level)
          const b = new THREE.Box3().setFromObject(piece);
          const c = b.getCenter(new THREE.Vector3());
          piece.position.x += spot.x - c.x;
          piece.position.z += spot.z - c.z;
          piece.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.receiveShadow = true;
              m.castShadow = false;
            }
          });
          this.group.add(piece);
        }
      })
      .catch((err: unknown) => {
        console.warn('[world] road_avenue.glb failed to load:', err);
      });
  }

  private build3DGrassTufts(): void {
    // Scatter the downloaded grass CHUNK meshes (simple_grass_chunks.glb)
    // everywhere the old procedural tufts went — same road/landmark exclusion
    // rules, but real photographed-looking clumps instead of flat blades.
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/grass_chunks.glb`)
      .then((gltf) => {
        interface Variant {
          geo: THREE.BufferGeometry;
          mat: THREE.Material | THREE.Material[];
          tris: number;
          cap: number;
          placed: number;
          mesh: THREE.InstancedMesh | null;
        }
        const variants: Variant[] = [];
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.geometry) return;
          const verts = m.geometry.getAttribute('position')?.count ?? 0;
          if (verts < 4 || verts > 20000) return; // skip degenerate + 50k ground tiles
          const geo = m.geometry.clone();
          geo.applyMatrix4(m.matrixWorld);
          geo.computeBoundingBox();
          const bb = geo.boundingBox;
          if (bb) {
            // base at the origin so each instance sits on the ground cleanly
            geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
          }
          const tris = (m.geometry.index ? m.geometry.index.count : verts) / 3;
          const cap = verts <= 50 ? 700 : verts <= 3000 ? 80 : verts <= 6000 ? 30 : 8;
          // Soft-blended cards would sort badly across 1000+ instances — force
          // cutout, but keep the threshold low or the soft grass alpha vanishes.
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            const sm = mat as THREE.MeshStandardMaterial;
            if (sm.transparent && (sm.alphaTest ?? 0) < 0.1) {
              sm.transparent = false;
              sm.alphaTest = 0.12;
            }
          }
          variants.push({ geo, mat: m.material, tris, cap, placed: 0, mesh: null });
        });
        if (variants.length === 0) return;

        // ---- placement: identical exclusion rules to the old tuft system ----
        const total = 1600;
        const transforms: THREE.Matrix4[] = [];
        const dummy = new THREE.Object3D();
        let attempts = 0;
        while (transforms.length < total && attempts < 9000) {
          attempts++;
          const gx = (Math.random() - 0.5) * 340;
          const gz = (Math.random() - 0.5) * 340;

          // Skip desert sand zones
          if (Math.abs(gx) > 190 || Math.abs(gz) > 190) continue;

          // Skip all roads, avenues & junctions
          if (
            Math.abs(gz - 14) < 10.5 ||
            Math.abs(gx) < 10.5 ||
            Math.abs(gx - 82) < 9.5 ||
            Math.abs(gx + 82) < 9.5 ||
            Math.abs(gz + 104) < 9.5 ||
            Math.abs(gz - 96) < 9.5 ||
            Math.abs(gx - 180) < 12 ||
            Math.abs(gx + 180) < 12 ||
            Math.abs(gz - 180) < 12 ||
            Math.abs(gz + 180) < 12
          ) {
            continue;
          }

          // Skip Taj Mahal & Charbagh forecourt
          if (Math.abs(gx) < 32 && gz < -14 && gz > -92) continue;
          // Skip Ram Mandir
          if (Math.hypot(gx - this.ramMandirBounds.cx, gz - this.ramMandirBounds.cz) < this.ramMandirBounds.radius + 3) continue;
          // Skip India Gate & Parking
          if (gx >= -24 && gx <= 46 && gz >= 88 && gz <= 140) continue;
          // Skip Flyover, Raj Mandir, Fuel Station, Helipad, Airport Runway
          if (gx <= -86 && Math.abs(gz) < 76) continue;
          if (gx <= -40 && gx >= -72 && gz >= 52 && gz <= 80) continue;
          if (gx >= 38 && gx <= 74 && gz >= 50 && gz <= 82) continue;
          if (Math.hypot(gx - 58, gz - 110) < 10) continue;
          if (gx >= 102 && gx <= 165) continue;
          // Skip outer skyscrapers
          if (Math.abs(gx) > 120 && Math.abs(gz) > 120) continue;
          if (Math.abs(gx - 42) < 14 && Math.abs(gz + 142) < 12) continue;
          if (Math.abs(gx + 42) < 14 && Math.abs(gz - 142) < 12) continue;
          // Skip the 8 neighborhood home plots
          if (Math.abs(gx) >= 22 && Math.abs(gx) <= 72 && ((gz >= 26 && gz <= 44) || (gz >= -11 && gz <= 7))) continue;

          dummy.position.set(gx, 0, gz);
          dummy.rotation.set((Math.random() - 0.5) * 0.14, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.14);
          const s = 0.8 + Math.random() * 0.85;
          dummy.scale.set(s, s * (0.85 + Math.random() * 0.45), s);
          dummy.updateMatrix();
          transforms.push(dummy.matrix.clone());
        }

        // ---- distribute across variants (light clumps carry most instances) ----
        const weights = variants.map((v) => 1 / (v.geo.getAttribute('position')?.count ?? 1));
        const totalW = weights.reduce((a, b) => a + b, 0);
        const color = new THREE.Color();
        const pickVariant = (): number => {
          for (let g = 0; g < 16; g++) {
            let r = Math.random() * totalW;
            for (let i = 0; i < variants.length; i++) {
              r -= weights[i];
              if (r <= 0) {
                if (variants[i].placed < variants[i].cap) return i;
                break;
              }
            }
          }
          return variants.findIndex((v) => v.placed < v.cap);
        };
        for (const t of transforms) {
          const vi = pickVariant();
          if (vi < 0) break;
          const v = variants[vi];
          if (!v.mesh) {
            v.mesh = new THREE.InstancedMesh(v.geo, v.mat, total);
            v.mesh.castShadow = false;
            v.mesh.receiveShadow = false;
            v.mesh.count = 0;
            this.group.add(v.mesh);
          }
          v.mesh.setMatrixAt(v.mesh.count, t);
          const b = 0.85 + Math.random() * 0.3;
          color.setRGB(b, b, b);
          v.mesh.setColorAt(v.mesh.count, color);
          v.mesh.count++;
          v.placed++;
        }
        for (const v of variants) {
          if (!v.mesh) continue;
          if (v.mesh.instanceColor) v.mesh.instanceColor.needsUpdate = true;
          v.mesh.instanceMatrix.needsUpdate = true;
        }
      })
      .catch((err: unknown) => {
        console.warn('[world] grass_chunks.glb failed to load:', err);
      });
  }

  /**
   * 1. Hawa Mahal (Jaipur Pink Palace) in the Rajasthan NW zone (-260, -260).
   */
  private buildHawaMahal(): void {
    const cx = -260;
    const cz = -260;
    const hawa = new THREE.Group();
    const bodies: RAPIER.RigidBody[] = [];

    const pinkMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xde7373, roughness: 0.78, bumpMap: this.stoneBump, bumpScale: 0.03 }),
      'stone',
    );
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xfdf2e9, roughness: 0.65 });
    const windowMat = new THREE.MeshStandardMaterial({ color: 0x2c1b18, roughness: 0.45, metalness: 0.2 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.25, metalness: 0.85 });

    // Raised sandstone plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(34, 1.4, 18), pinkMat);
    plinth.position.set(cx, 0.7, cz);
    plinth.receiveShadow = true;
    hawa.add(plinth);
    bodies.push(this.physics.addStaticBox(cx, 0.7, cz, 34, 1.4, 18));

    // 5 stepped pyramid tiers of the Pink Palace facade
    const tiers: Array<[number, number, number, number]> = [
      // [yBase, width, height, depth]
      [1.4, 30, 5.0, 14],
      [6.4, 25, 4.6, 12],
      [11.0, 20, 4.2, 10],
      [15.2, 14, 3.8, 8],
      [19.0, 8, 3.2, 6],
    ];

    for (const [yBase, w, h, d] of tiers) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), pinkMat);
      block.position.set(cx, yBase + h / 2, cz);
      block.receiveShadow = true;
      hawa.add(block);
      bodies.push(this.physics.addStaticBox(cx, yBase + h / 2, cz, w, h, d));

      // Cream cornice trim along each tier
      const cornice = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, 0.35, d + 0.6), creamMat);
      cornice.position.set(cx, yBase + h + 0.15, cz);
      hawa.add(cornice);

      // Tiered Jharokha arched bay windows across the South (+Z) and North (-Z) facades
      const cols = Math.max(3, Math.floor(w / 3.0));
      const startX = cx - ((cols - 1) * 2.6) / 2;
      for (let i = 0; i < cols; i++) {
        const jx = startX + i * 2.6;
        for (const zSide of [-1, 1]) {
          const jz = cz + zSide * (d / 2 + 0.35);
          const bay = new THREE.Mesh(new THREE.BoxGeometry(1.5, h * 0.62, 0.8), pinkMat);
          bay.position.set(jx, yBase + h * 0.48, jz);
          hawa.add(bay);

          const win = new THREE.Mesh(new THREE.BoxGeometry(0.85, h * 0.36, 0.9), windowMat);
          win.position.set(jx, yBase + h * 0.46, jz + zSide * 0.05);
          hawa.add(win);

          const dome = new THREE.Mesh(new THREE.SphereGeometry(0.75, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), creamMat);
          dome.position.set(jx, yBase + h * 0.79, jz);
          hawa.add(dome);
        }
      }
    }

    // Crown domed chhatris & gold kalash finials at the top
    for (const dx of [-2.4, 0, 2.4]) {
      const chhatriDome = new THREE.Mesh(new THREE.SphereGeometry(1.3, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), creamMat);
      chhatriDome.position.set(cx + dx, 22.3, cz);
      hawa.add(chhatriDome);

      const finial = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.9, 8), goldMat);
      finial.position.set(cx + dx, 23.9, cz);
      hawa.add(finial);
    }

    this.group.add(hawa);
    this.destructibles.push({
      id: 'hawa-mahal',
      name: 'Hawa Mahal',
      mesh: hawa,
      bodies,
      cx,
      cz,
      radius: 18,
      color: 0xde7373,
      destroyed: false,
    });
  }

  /**
   * 2. Indian Cricket Stadium (Motera / Wankhede Bowl) in the SE expanded zone (265, 250).
   */
  private buildCricketStadium(): void {
    const cx = 265;
    const cz = 250;
    const stadium = new THREE.Group();
    const bodies: RAPIER.RigidBody[] = [];

    const turfMat = wetTag(new THREE.MeshStandardMaterial({ color: 0x2d7a36, roughness: 0.88 }), 'grass');
    const pitchMat = new THREE.MeshStandardMaterial({ color: 0xd4b483, roughness: 0.9 });
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const concreteMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.82 }), 'stone');
    const tierNavyMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.7 });
    const tierSaffronMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.7 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.35 });
    const floodLightMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });

    // Lush green outfield & central cricket pitch
    const outfield = new THREE.Mesh(new THREE.CircleGeometry(42, 48), turfMat);
    outfield.rotation.x = -Math.PI / 2;
    outfield.position.set(cx, 0.06, cz);
    outfield.receiveShadow = true;
    this.group.add(outfield);

    const pitch = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 20), pitchMat);
    pitch.rotation.x = -Math.PI / 2;
    pitch.position.set(cx, 0.07, cz);
    this.group.add(pitch);

    const boundaryRing = new THREE.Mesh(new THREE.RingGeometry(36.5, 37.1, 48), lineMat);
    boundaryRing.rotation.x = -Math.PI / 2;
    boundaryRing.position.set(cx, 0.075, cz);
    this.group.add(boundaryRing);

    // Circular tiered stands (24 radial bowl segments)
    const segs = 24;
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);

      // Lower stand tier
      const rLow = 45.5;
      const lowTier = new THREE.Mesh(new THREE.BoxGeometry(12.8, 4.5, 6.5), i % 2 === 0 ? tierNavyMat : tierSaffronMat);
      lowTier.position.set(cx + cos * rLow, 2.25, cz + sin * rLow);
      lowTier.rotation.y = -ang + Math.PI / 2;
      lowTier.receiveShadow = true;
      stadium.add(lowTier);

      // Upper stand tier + outer concrete bowl wall
      const rHigh = 52.0;
      const highTier = new THREE.Mesh(new THREE.BoxGeometry(14.5, 8.5, 7.2), concreteMat);
      highTier.position.set(cx + cos * rHigh, 6.5, cz + sin * rHigh);
      highTier.rotation.y = -ang + Math.PI / 2;
      highTier.receiveShadow = true;
      stadium.add(highTier);

      // Physics collider per stadium bowl segment
      bodies.push(this.physics.addStaticBoxYaw(cx + cos * 49, 5.5, cz + sin * 49, 14.5, 11, 13, -ang + Math.PI / 2));
    }

    // 4 Tall Floodlight Towers at the diagonal corners
    const towerOffsets: Array<[number, number]> = [
      [-45, -45],
      [45, -45],
      [-45, 45],
      [45, 45],
    ];
    for (const [ox, oz] of towerOffsets) {
      const tx = cx + ox;
      const tz = cz + oz;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.85, 28, 10), steelMat);
      mast.position.set(tx, 14, tz);
      stadium.add(mast);
      bodies.push(this.physics.addStaticBox(tx, 14, tz, 1.8, 28, 1.8));

      const head = new THREE.Mesh(new THREE.BoxGeometry(8.5, 4.2, 0.9), steelMat);
      head.position.set(tx, 28.5, tz);
      head.lookAt(cx, 10, cz);
      stadium.add(head);

      const panel = new THREE.Mesh(new THREE.BoxGeometry(7.8, 3.4, 1.05), floodLightMat);
      panel.position.set(tx, 28.5, tz);
      panel.lookAt(cx, 10, cz);
      stadium.add(panel);
    }

    this.group.add(stadium);
    this.destructibles.push({
      id: 'cricket-stadium',
      name: 'Cricket Stadium',
      mesh: stadium,
      bodies,
      cx,
      cz,
      radius: 56,
      color: 0xea580c,
      destroyed: false,
    });
  }

  /**
   * 3. Charminar Chowk in the NE expanded zone (260, -240).
   */
  private buildCharminarChowk(): void {
    const cx = 260;
    const cz = -240;
    const charminar = new THREE.Group();
    const bodies: RAPIER.RigidBody[] = [];

    const limeMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xe6d5b8, roughness: 0.78, bumpMap: this.stoneBump, bumpScale: 0.03 }),
      'stone',
    );
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xf7efe1, roughness: 0.65 });
    const archDarkMat = new THREE.MeshStandardMaterial({ color: 0x3b2f26, roughness: 0.85 });
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xfaf5eb, roughness: 0.55 });

    // Raised stone plinth (flush enough at edges or open archway floor)
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(24, 0.4, 24), limeMat);
    plinth.position.set(cx, 0.2, cz);
    plinth.receiveShadow = true;
    charminar.add(plinth);

    // 4 Corner Piers + Tall Minarets (leaving central N-S & E-W arches open to drive/walk through!)
    const pierOffset = 7.6;
    const corners: Array<[number, number]> = [
      [-pierOffset, -pierOffset],
      [pierOffset, -pierOffset],
      [-pierOffset, pierOffset],
      [pierOffset, pierOffset],
    ];

    for (const [ox, oz] of corners) {
      const px = cx + ox;
      const pz = cz + oz;

      // Corner pier base
      const pier = new THREE.Mesh(new THREE.BoxGeometry(5.2, 14, 5.2), limeMat);
      pier.position.set(px, 7.2, pz);
      pier.receiveShadow = true;
      charminar.add(pier);
      bodies.push(this.physics.addStaticBox(px, 7.2, pz, 5.2, 14, 5.2));

      // Tall Octagonal/Cylindrical Minaret shaft
      const minaret = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.85, 18, 12), limeMat);
      minaret.position.set(px, 23, pz);
      charminar.add(minaret);

      // Double minaret balconies
      for (const by of [18.5, 25.5]) {
        const balcony = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.1, 0.65, 12), trimMat);
        balcony.position.set(px, by, pz);
        charminar.add(balcony);
      }

      // Bulbous minaret dome
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1.75, 14, 10), domeMat);
      dome.scale.set(1, 1.25, 1);
      dome.position.set(px, 32.5, pz);
      charminar.add(dome);
    }

    // Upper gallery & roof deck spanning across all 4 piers (y = 12..16.5)
    const upperDeck = new THREE.Mesh(new THREE.BoxGeometry(20.4, 4.2, 20.4), limeMat);
    upperDeck.position.set(cx, 14.3, cz);
    charminar.add(upperDeck);

    const roofCornice = new THREE.Mesh(new THREE.BoxGeometry(21.4, 0.6, 21.4), trimMat);
    roofCornice.position.set(cx, 16.7, cz);
    charminar.add(roofCornice);

    // 4 Grand Arch spandrels & decorative upper arcade panels
    for (const side of [-1, 1]) {
      const archNS = new THREE.Mesh(new THREE.BoxGeometry(10, 2.2, 1.2), archDarkMat);
      archNS.position.set(cx, 11.1, cz + side * 9.5);
      charminar.add(archNS);

      const archEW = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.2, 10), archDarkMat);
      archEW.position.set(cx + side * 9.5, 11.1, cz);
      charminar.add(archEW);
    }

    this.group.add(charminar);
    this.destructibles.push({
      id: 'charminar',
      name: 'Charminar Chowk',
      mesh: charminar,
      bodies,
      cx,
      cz,
      radius: 14,
      color: 0xe6d5b8,
      destroyed: false,
    });
  }

  private buildBoundaryWalls(): void {
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xb59c80,
      roughness: 0.9,
      bumpMap: this.stoneBump,
      bumpScale: 0.03,
    });
    const len = WORLD_HALF_SIZE * 2;
    const walls: Array<[number, number, number, number]> = [
      // North wall (z = -440), split at x = -14..+14 for North Gateway to Yas Marina F1 Circuit
      [-227, -WORLD_HALF_SIZE, 426, 1.5],
      [227, -WORLD_HALF_SIZE, 426, 1.5],
      // South wall (z = +440), split cleanly around x = 120..150 for the 2 km Airport Runway at x = 135
      [-160, WORLD_HALF_SIZE, 560, 1.5],
      [295, WORLD_HALF_SIZE, 290, 1.5],
      // West wall (x = -440)
      [-WORLD_HALF_SIZE, 0, 1.5, len],
      // East wall (x = +440), with gateway opening at z = 14 (z = 2..26)
      [WORLD_HALF_SIZE, -219, 1.5, 442],
      [WORLD_HALF_SIZE, 233, 1.5, 414],
    ];

    for (const [x, z, w, d] of walls) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 3.2, d), wallMat);
      wall.position.set(x, 1.6, z);
      wall.receiveShadow = true;
      this.group.add(wall);
      this.physics.addStaticBox(x, 1.6, z, w, 3.2, d);
    }
  }

  /**
   * Merge Yas Marina F1 Circuit (yas_marina.glb) cleanly north of the city
   * wall at (0, 0.03, -690), linked via the North Gateway Boulevard (z = -440).
   */
  private buildYasMarinaCircuit(): void {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    void loadGltfWithCache(loader, `${import.meta.env.BASE_URL}models/yas_marina.glb`)
      .then((gltf) => {
        const model = gltf.scene;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = false;
          m.receiveShadow = true;
          const mat = m.material as THREE.MeshStandardMaterial;
          if (mat && typeof mat.roughness === 'number') {
            mat.roughness = Math.max(0.12, mat.roughness);
          }
        });
        const rawBox = new THREE.Box3().setFromObject(model);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const maxHoriz = Math.max(rawSize.x, rawSize.z, 0.001);
        // Scale circuit to a 600m x 600m F1 layout north of the city wall —
        // the old 360m fit was too cramped for real-size vehicles.
        const fitScale = 600 / maxHoriz;
        model.scale.setScalar(fitScale);
        model.updateMatrixWorld(true);
        const fittedBox = new THREE.Box3().setFromObject(model);
        const center = fittedBox.getCenter(new THREE.Vector3());

        // The drivable ribbon (material PaletteMaterial002) defines the true
        // asphalt level: sit its lowest point flush with the physics ground so
        // cars drive ON the circuit instead of a road below the visible map.
        let trackY = Infinity;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          if (mats.some((mat) => mat.name === 'PaletteMaterial002')) {
            const b = new THREE.Box3().setFromObject(m);
            if (Number.isFinite(b.min.y)) trackY = Math.min(trackY, b.min.y);
          }
        });
        if (!Number.isFinite(trackY)) trackY = fittedBox.min.y;

        model.position.set(-center.x, -trackY + 0.03, -620 - center.z);
        this.yasMarinaGroup.add(model);
        this.group.add(this.yasMarinaGroup);
      })
      .catch((err: unknown) => {
        console.warn('[world] yas_marina.glb failed to load:', err);
      });
  }
}
