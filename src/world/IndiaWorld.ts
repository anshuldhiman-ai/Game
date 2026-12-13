import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';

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
  surfaceMaterial,
  type SurfaceMaps,
} from './RoadTextures';
import { wetTag } from './WetSurfaces';

export const WORLD_HALF_SIZE = 120;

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
  public readonly ramMandirBounds = { cx: -54, cz: -64, radius: 18 };
  private physics: PhysicsWorld;
  private stoneBump = makeNoiseBumpTexture(256, 30);
  private asphaltMaps: SurfaceMaps = makeAsphaltMaps();
  private grassMaps: SurfaceMaps = makeGrassMaps();
  private junctionMaps: SurfaceMaps = makeJunctionMaps();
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
    this.build3DRoadDetailsAndRoundabout();
    this.buildTajMahal();
    this.buildRamMandir();
    this.buildHelipad();
    this.buildIndianNeighborhood();
    this.buildTreesAndLamps();
    this.buildBoundaryWalls();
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
    const groundSize = WORLD_HALF_SIZE * 2 + 40;
    const groundMat = surfaceMaterial(this.grassMaps, {
      repeatX: groundSize / 4,
      repeatY: groundSize / 4,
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

    const addRoad = (cx: number, cz: number, width: number, length: number, rotY: number) => {
      const mat = surfaceMaterial(this.asphaltMaps, {
        repeatX: 1,
        repeatY: Math.max(1, length / TILE),
        roughness: 1,
        envMapIntensity: 0.45,
        normalScale: 1.1,
        wet: 'road',
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = rotY;
      mesh.position.set(cx, ROAD_Y, cz);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };

    // Main east-west avenue, split at x = 0 junction so zero planes overlap.
    addRoad(-63.5, 14, 14, 113, Math.PI / 2);
    addRoad(45, 14, 14, 60, Math.PI / 2);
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

    // 6. Real 3D Instanced Grass Tufts (1 draw call for lightweight 3D depth!)
    const tuftGeo = new THREE.ConeGeometry(0.14, 0.34, 4);
    tuftGeo.translate(0, 0.2, 0);
    const tuftMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0.02 });
    const tuftCount = 2400;
    const grassInstances = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftCount);
    const dummy = new THREE.Object3D();
    const gColor = new THREE.Color();
    const grassPalette = [0x3b7a34, 0x4b8f3c, 0x5aa346, 0x3f6e2d];
    let placed = 0;
    let attempts = 0;
    while (placed < tuftCount && attempts < 7500) {
      attempts++;
      const gx = (Math.random() - 0.5) * 204;
      const gz = (Math.random() - 0.5) * 204;
      if (
        Math.abs(gz - 14) < 10.5 ||
        Math.abs(gx) < 10.5 ||
        Math.abs(gx - 82) < 10 ||
        Math.abs(gx + 82) < 10 ||
        Math.abs(gz + 104) < 10 ||
        Math.abs(gz - 96) < 10
      ) {
        continue;
      }
      if (gz < -14 && Math.abs(gx) < 32) continue;
      if (gx >= -22 && gx <= 44 && gz >= 92 && gz <= 136) continue; // India Gate & Parking
      if (gx <= -86 && Math.abs(gz) < 76) continue; // Flyover
      if (gx <= -40 && gx >= -72 && gz >= 52 && gz <= 80) continue; // Raj Mandir
      if (gx >= 40 && gx <= 72 && gz >= 52 && gz <= 80) continue; // Fuel Station
      dummy.position.set(gx, 0, gz);
      dummy.rotation.set((Math.random() - 0.5) * 0.16, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.16);
      const s = 0.75 + Math.random() * 0.95;
      dummy.scale.set(s, s * (0.85 + Math.random() * 0.45), s);
      dummy.updateMatrix();
      grassInstances.setMatrixAt(placed, dummy.matrix);
      gColor.setHex(grassPalette[placed % grassPalette.length]);
      grassInstances.setColorAt(placed, gColor);
      placed++;
    }
    grassInstances.count = placed;
    if (grassInstances.instanceColor) grassInstances.instanceColor.needsUpdate = true;
    grassInstances.instanceMatrix.needsUpdate = true;
    this.group.add(grassInstances);

    // 7. Indian Highway Overhead Gantry Sign across North-South Avenue at (0, 26)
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

    // 10. Taj Mahal Reflecting Pool Marble Fountains
    const waterJetMat = new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x7dd3fc,
      emissiveIntensity: 0.5,
      transparent: true,
      opacity: 0.78,
    });
    for (let fz = -24; fz >= -44; fz -= 5) {
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.25, 0.35, 12), curbLightMat);
      bowl.position.set(0, 0.22, fz);
      this.group.add(bowl);
      const jet = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1.15, 8), waterJetMat);
      jet.position.set(0, 0.95, fz);
      this.group.add(jet);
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

    // Red sandstone forecourt
    const forecourt = new THREE.Mesh(new THREE.BoxGeometry(56, 0.25, 62), sandstoneMat);
    forecourt.position.set(0, 0.125, tajZ + 8);
    forecourt.receiveShadow = true;
    this.group.add(forecourt);

    // Charbagh Reflecting Pool leading to Taj Mahal
    const poolFrame = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.36, 36), marbleMat);
    poolFrame.position.set(0, 0.18, tajZ + 38);
    poolFrame.receiveShadow = true;
    this.group.add(poolFrame);

    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0x165f82,
      roughness: 0.06,
      metalness: 0.12,
      clearcoat: 1.0,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 34.4), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, 0.37, tajZ + 38);
    this.group.add(water);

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
    const sandstoneMat = wetTag(
      new THREE.MeshStandardMaterial({
        color: 0xe2a87e,
        roughness: 0.78,
        bumpMap: this.stoneBump,
        bumpScale: 0.03,
      }),
      'stone',
    );
    const trimMat = wetTag(
      new THREE.MeshStandardMaterial({ color: 0xc97b53, roughness: 0.8 }),
      'stone',
    );
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      metalness: 0.88,
      roughness: 0.2,
      emissive: 0xb45309,
      emissiveIntensity: 0.15,
    });
    const saffronMat = new THREE.MeshStandardMaterial({
      color: 0xff6b00,
      emissive: 0xff6b00,
      emissiveIntensity: 0.35,
      roughness: 0.5,
      side: THREE.DoubleSide,
    });

    // Stepped Jagati Sandstone Plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(28, 1.8, 32), trimMat);
    plinth.position.set(rx, 0.9, rz);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    temple.add(plinth);
    this.physics.addStaticBox(rx, 0.9, rz, 28, 1.8, 32);

    // Grand Entry Steps (+Z facing)
    for (let s = 0; s < 5; s++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(8, 0.36, 0.9), sandstoneMat);
      step.position.set(rx, 0.18 + s * 0.36, rz + 16 + (4 - s) * 0.85);
      temple.add(step);
    }

    // Sanctum & Mandapa Halls
    const hall = new THREE.Mesh(new THREE.BoxGeometry(16, 7.2, 20), sandstoneMat);
    hall.position.set(rx, 1.8 + 3.6, rz - 1);
    hall.castShadow = true;
    hall.receiveShadow = true;
    temple.add(hall);
    this.physics.addStaticBox(rx, 5.4, rz - 1, 16, 7.2, 20);

    // Ornate Carved Columns along Perimeter
    for (const sx of [-7.5, -3.5, 3.5, 7.5]) {
      for (const sz of [-10, -4, 2, 8]) {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 7.2, 10), trimMat);
        col.position.set(rx + sx, 5.4, rz + sz);
        col.castShadow = true;
        temple.add(col);
      }
    }

    // 3 Tiered Mandapa Domes (Nritya, Rang, Gudh Mandapa)
    for (const [dz, r, h] of [
      [7.5, 2.8, 3.4],
      [2.5, 3.4, 4.4],
      [-2.5, 3.8, 5.2],
    ] as const) {
      const dome = new THREE.Mesh(new THREE.ConeGeometry(r, h, 8), sandstoneMat);
      dome.position.set(rx, 9.0 + h / 2, rz + dz);
      dome.castShadow = true;
      temple.add(dome);
      const kalash = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.24, 1.1, 8), goldMat);
      kalash.position.set(rx, 9.0 + h + 0.5, rz + dz);
      temple.add(kalash);
    }

    // Towering Nagara Shikhara Spire over Garbhagriha
    const shikhara = new THREE.Mesh(new THREE.ConeGeometry(4.6, 13.5, 8), trimMat);
    shikhara.position.set(rx, 9.0 + 6.75, rz - 7.5);
    shikhara.castShadow = true;
    temple.add(shikhara);

    const amalaka = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 0.7, 12), goldMat);
    amalaka.position.set(rx, 22.8, rz - 7.5);
    temple.add(amalaka);

    const mainKalash = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.35, 2.6, 10), goldMat);
    mainKalash.position.set(rx, 24.4, rz - 7.5);
    temple.add(mainKalash);

    // Saffron Dhwaja Flag at Apex
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.3), saffronMat);
    flag.position.set(rx + 1.4, 25.0, rz - 7.5);
    temple.add(flag);

    this.group.add(temple);
  }

  private buildIndianNeighborhood(): void {
    const specs: Array<{
      x: number;
      z: number;
      w: number;
      h: number;
      d: number;
      wall: string;
      trim: string;
      accent: number;
      faceDir: 1 | -1;
    }> = [
      { x: -32, z: 32, w: 15, h: 8.2, d: 12, wall: '#f2e4cf', trim: '#9e472a', accent: 0xd97706, faceDir: -1 },
      { x: -54, z: 32, w: 14, h: 8.6, d: 12, wall: '#e6ead8', trim: '#2e5746', accent: 0x0f766e, faceDir: -1 },
      { x: 32, z: 32, w: 15, h: 8.2, d: 12, wall: '#f6ebd4', trim: '#7c4a2d', accent: 0xb45309, faceDir: -1 },
      { x: 54, z: 32, w: 14, h: 7.8, d: 12, wall: '#e4ecf2', trim: '#2f4b66', accent: 0x2563eb, faceDir: -1 },
      { x: -34, z: -2, w: 15, h: 8.4, d: 12, wall: '#f4dfd3', trim: '#8c3b2f', accent: 0xdc2626, faceDir: 1 },
      { x: -56, z: -2, w: 14, h: 7.8, d: 12, wall: '#ede2cd', trim: '#5a432e', accent: 0x0d9488, faceDir: 1 },
      { x: 34, z: -2, w: 15, h: 8.2, d: 12, wall: '#efe6f4', trim: '#583b6e', accent: 0x7c3aed, faceDir: 1 },
      { x: 56, z: -2, w: 14, h: 8.6, d: 12, wall: '#e3ece2', trim: '#2e5742', accent: 0x16a34a, faceDir: 1 },
      { x: -32, z: 68, w: 16, h: 8.2, d: 13, wall: '#f6e2c6', trim: '#9a4d28', accent: 0xea580c, faceDir: 1 },
      { x: 32, z: 68, w: 16, h: 8.4, d: 13, wall: '#f0e4cc', trim: '#6d4c2f', accent: 0x15803d, faceDir: 1 },
    ];

    const terracottaTex = makeTerracottaTileTexture();
    const terracottaMat = wetTag(
      new THREE.MeshStandardMaterial({
        map: terracottaTex,
        roughness: 0.78,
      }),
      'stone',
    );
    const floorTex = makeIndianFloorTileTexture();
    const floorMat = wetTag(
      new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.65,
      }),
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
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a438, metalness: 0.85, roughness: 0.25 });
    const tankMat = new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.6 });
    const stonePlinthMat = new THREE.MeshStandardMaterial({
      color: 0xb99d80,
      roughness: 0.88,
      bumpMap: this.stoneBump,
      bumpScale: 0.03,
    });
    const windowGlassMat = new THREE.MeshStandardMaterial({
      color: 0x1e2e3d,
      roughness: 0.2,
      metalness: 0.3,
    });
    const warmInteriorMat = new THREE.MeshStandardMaterial({
      color: 0xfff1d0,
      emissive: 0xffd28a,
      emissiveIntensity: 0.65,
      roughness: 0.4,
    });
    const cushionMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.85 });
    const mattressMat = new THREE.MeshStandardMaterial({ color: 0xf4ece0, roughness: 0.9 });
    const potMat = new THREE.MeshStandardMaterial({ color: 0xb4532a, roughness: 0.85 });
    const plantMat = new THREE.MeshStandardMaterial({ color: 0x2d7a3a, roughness: 0.8 });

    const groundFloorH = 3.8;
    const plinthH = 0.28;
    const wallT = 0.34;
    const doorW = 2.6;
    const doorH = 2.65;
    const porchD = 2.6;

    for (const [hIdx, b] of specs.entries()) {
      const houseBodies: RAPIER.RigidBody[] = [];
      const tex = makeIndianHouseFacade(b.wall, b.trim);
      const wallMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.86,
        bumpMap: this.stoneBump,
        bumpScale: 0.02,
      });
      const trimMat = new THREE.MeshStandardMaterial({ color: b.trim, roughness: 0.8 });
      const interiorWallMat = new THREE.MeshStandardMaterial({ color: 0xfbf5ea, roughness: 0.9 });

      const houseGroup = new THREE.Group();
      this.group.add(houseGroup);

      // Room footprint sits behind the front verandah porch
      const roomD = b.d - porchD;
      const roomCenterZ = b.z - b.faceDir * (porchD / 2);
      const frontZ = roomCenterZ + b.faceDir * (roomD / 2);
      const backZ = roomCenterZ - b.faceDir * (roomD / 2);
      const leftX = b.x - b.w / 2;
      const rightX = b.x + b.w / 2;

      // 1. Raised Plinth (Otla) covering both room & verandah
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.6, plinthH, b.d + 0.4), stonePlinthMat);
      plinth.position.set(b.x, plinthH / 2, b.z);
      plinth.receiveShadow = true;
      plinth.castShadow = true;
      houseGroup.add(plinth);
      houseBodies.push(this.physics.addStaticBox(b.x, plinthH / 2, b.z, b.w + 0.6, plinthH, b.d + 0.4));

      // Front entry steps leading up onto the verandah
      const stepZ = b.z + b.faceDir * (b.d / 2 + 0.55);
      const step1 = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.14, 0.7), stonePlinthMat);
      step1.position.set(b.x, 0.07, stepZ);
      step1.receiveShadow = true;
      houseGroup.add(step1);
      houseBodies.push(this.physics.addStaticBox(b.x, 0.07, stepZ, 3.8, 0.14, 0.7));

      // Interior Athangudi-patterned floor
      const interiorFloor = new THREE.Mesh(
        new THREE.BoxGeometry(b.w - wallT * 2, 0.04, roomD - wallT * 2),
        floorMat,
      );
      interiorFloor.position.set(b.x, plinthH + 0.02, roomCenterZ);
      interiorFloor.receiveShadow = true;
      houseGroup.add(interiorFloor);

      // 2. Hollow Ground-Floor Walls (walkable interior!)
      const wallY = plinthH + groundFloorH / 2;

      // Back wall
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(b.w, groundFloorH, wallT), wallMat);
      backWall.position.set(b.x, wallY, backZ);
      backWall.castShadow = true;
      backWall.receiveShadow = true;
      houseGroup.add(backWall);
      houseBodies.push(this.physics.addStaticBox(b.x, wallY, backZ, b.w, groundFloorH, wallT));

      // Left & Right side walls
      for (const sx of [leftX + wallT / 2, rightX - wallT / 2]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(wallT, groundFloorH, roomD), wallMat);
        sideWall.position.set(sx, wallY, roomCenterZ);
        sideWall.castShadow = true;
        sideWall.receiveShadow = true;
        houseGroup.add(sideWall);
        houseBodies.push(this.physics.addStaticBox(sx, wallY, roomCenterZ, wallT, groundFloorH, roomD));
      }

      // Front wall split around central 2.6m wide doorway
      const sidePierW = (b.w - doorW) / 2;
      for (const dir of [-1, 1]) {
        const pierX = b.x + dir * (doorW / 2 + sidePierW / 2);
        const frontPier = new THREE.Mesh(new THREE.BoxGeometry(sidePierW, groundFloorH, wallT), wallMat);
        frontPier.position.set(pierX, wallY, frontZ);
        frontPier.castShadow = true;
        frontPier.receiveShadow = true;
        houseGroup.add(frontPier);
        houseBodies.push(this.physics.addStaticBox(pierX, wallY, frontZ, sidePierW, groundFloorH, wallT));

        // Front windows with chajja sunshade & grille on each pier
        const winX = pierX;
        const winY = plinthH + 1.85;
        const winFrame = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.35, wallT + 0.08), teakMat);
        winFrame.position.set(winX, winY, frontZ);
        houseGroup.add(winFrame);

        const winGlass = new THREE.Mesh(new THREE.BoxGeometry(1.46, 1.12, wallT + 0.1), windowGlassMat);
        winGlass.position.set(winX, winY, frontZ);
        houseGroup.add(winGlass);

        // Chajja (Indian window sunshade)
        const chajja = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.12, 0.58), trimMat);
        chajja.position.set(winX, winY + 0.78, frontZ + b.faceDir * 0.28);
        chajja.castShadow = true;
        houseGroup.add(chajja);
      }

      // Front doorway lintel above 2.65m height
      const lintelH = groundFloorH - doorH;
      const lintelY = plinthH + doorH + lintelH / 2;
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(doorW, lintelH, wallT), wallMat);
      lintel.position.set(b.x, lintelY, frontZ);
      lintel.castShadow = true;
      houseGroup.add(lintel);
      houseBodies.push(this.physics.addStaticBox(b.x, lintelY, frontZ, doorW, lintelH, wallT));

      // Carved Teakwood Door Frame + Open Double Doors swung inward
      const doorTopFrame = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.18, 0.16, wallT + 0.12), teakMat);
      doorTopFrame.position.set(b.x, plinthH + doorH + 0.04, frontZ);
      houseGroup.add(doorTopFrame);

      for (const side of [-1, 1]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, doorH, wallT + 0.12), teakMat);
        jamb.position.set(b.x + side * (doorW / 2 - 0.05), plinthH + doorH / 2, frontZ);
        houseGroup.add(jamb);

        // Open door leaf swung inward so path is clear
        const doorLeaf = new THREE.Mesh(new THREE.BoxGeometry(1.15, doorH - 0.12, 0.08), teakMat);
        doorLeaf.position.set(
          b.x + side * (doorW / 2 - 0.15),
          plinthH + doorH / 2,
          frontZ - b.faceDir * 0.62,
        );
        doorLeaf.rotation.y = side * b.faceDir * 1.15;
        doorLeaf.castShadow = true;
        houseGroup.add(doorLeaf);
      }

      // 3. Shaded Front Verandah (Columns + Terracotta Sloped Chhajja Roof)
      const porchFrontZ = b.z + b.faceDir * (b.d / 2 - 0.15);
      const colPositions = [-b.w / 2 + 0.5, -doorW / 2 - 0.4, doorW / 2 + 0.4, b.w / 2 - 0.5];
      for (const cxOff of colPositions) {
        const px = b.x + cxOff;
        const colBase = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.45, 0.44), trimMat);
        colBase.position.set(px, plinthH + 0.225, porchFrontZ);
        houseGroup.add(colBase);

        const colShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, groundFloorH - 0.45, 12), interiorWallMat);
        colShaft.position.set(px, plinthH + 0.45 + (groundFloorH - 0.45) / 2, porchFrontZ);
        colShaft.castShadow = true;
        houseGroup.add(colShaft);
        houseBodies.push(this.physics.addStaticBox(px, plinthH + groundFloorH / 2, porchFrontZ, 0.36, groundFloorH, 0.36));
      }

      // Sloped Mangalore Terracotta Roof over the Verandah
      const porchRoof = new THREE.Mesh(
        new THREE.BoxGeometry(b.w + 0.8, 0.18, porchD + 0.8),
        terracottaMat,
      );
      porchRoof.position.set(b.x, plinthH + groundFloorH - 0.15, frontZ + b.faceDir * (porchD / 2 + 0.1));
      porchRoof.rotation.x = b.faceDir * 0.24;
      porchRoof.castShadow = true;
      houseGroup.add(porchRoof);

      // 4. Interior Warm Lamp & Furnishings (kept along side/back walls so center is open)
      const ceilingLamp = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 0.18, 12), warmInteriorMat);
      ceilingLamp.position.set(b.x, plinthH + groundFloorH - 0.18, roomCenterZ);
      houseGroup.add(ceilingLamp);

      // Diwan / Charpai seating against back-left wall
      const diwanX = b.x - b.w * 0.24;
      const diwanZ = backZ + b.faceDir * 1.35;
      const diwanFrame = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.38, 1.15), teakMat);
      diwanFrame.position.set(diwanX, plinthH + 0.19, diwanZ);
      diwanFrame.castShadow = true;
      houseGroup.add(diwanFrame);
      houseBodies.push(this.physics.addStaticBox(diwanX, plinthH + 0.25, diwanZ, 2.4, 0.5, 1.15));

      const mattress = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.14, 1.05), mattressMat);
      mattress.position.set(diwanX, plinthH + 0.44, diwanZ);
      houseGroup.add(mattress);

      for (const cOff of [-0.75, 0, 0.75]) {
        const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.32, 0.22), cushionMat);
        cushion.position.set(diwanX + cOff, plinthH + 0.64, diwanZ - b.faceDir * 0.36);
        houseGroup.add(cushion);
      }

      // Low Chauki coffee table + brass pot
      const tableZ = diwanZ + b.faceDir * 1.25;
      const chauki = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.34, 0.7), teakMat);
      chauki.position.set(diwanX, plinthH + 0.17, tableZ);
      houseGroup.add(chauki);
      const brassPot = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.22, 10), brassMat);
      brassPot.position.set(diwanX, plinthH + 0.45, tableZ);
      houseGroup.add(brassPot);

      // Indoor potted plant in corner
      const plantX = b.x + b.w * 0.34;
      const plantZ = backZ + b.faceDir * 0.9;
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.18, 0.42, 10), potMat);
      pot.position.set(plantX, plinthH + 0.21, plantZ);
      houseGroup.add(pot);
      const leaves = new THREE.Mesh(new THREE.DodecahedronGeometry(0.42, 0), plantMat);
      leaves.position.set(plantX, plinthH + 0.68, plantZ);
      houseGroup.add(leaves);

      // 5. Ceiling Slab + Upper Floor Volume + Jaali Balcony + Terracotta Roof & Water Tank
      const upperBaseY = plinthH + groundFloorH;
      const ceilingSlab = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.3, 0.26, roomD + 0.3), trimMat);
      ceilingSlab.position.set(b.x, upperBaseY + 0.13, roomCenterZ);
      ceilingSlab.castShadow = true;
      houseGroup.add(ceilingSlab);
      houseBodies.push(this.physics.addStaticBox(b.x, upperBaseY + 0.13, roomCenterZ, b.w + 0.3, 0.26, roomD + 0.3));

      const upperH = b.h - upperBaseY;
      const upperBody = new THREE.Mesh(new THREE.BoxGeometry(b.w - 0.6, upperH, roomD - 0.4), wallMat);
      upperBody.position.set(b.x, upperBaseY + 0.26 + upperH / 2, roomCenterZ);
      upperBody.castShadow = true;
      upperBody.receiveShadow = true;
      houseGroup.add(upperBody);
      houseBodies.push(this.physics.addStaticBox(b.x, upperBaseY + 0.26 + upperH / 2, roomCenterZ, b.w - 0.6, upperH, roomD - 0.4));

      // Upper floor windows with chajjas
      for (const wxOff of [-b.w * 0.26, 0, b.w * 0.26]) {
        const uw = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.35, 0.14), windowGlassMat);
        uw.position.set(b.x + wxOff, upperBaseY + 2.0, frontZ - b.faceDir * 0.15);
        houseGroup.add(uw);

        const uChajja = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.12, 0.52), trimMat);
        uChajja.position.set(b.x + wxOff, upperBaseY + 2.75, frontZ + b.faceDir * 0.12);
        houseGroup.add(uChajja);
      }

      // Upper Balcony with Terracotta Jaali Lattice Railing
      const balFloor = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.68, 0.2, 1.75), trimMat);
      balFloor.position.set(b.x, upperBaseY + 0.2, frontZ + b.faceDir * 0.85);
      balFloor.castShadow = true;
      houseGroup.add(balFloor);

      const jaaliRail = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.68, 0.95, 0.08), jaaliMat);
      jaaliRail.position.set(b.x, upperBaseY + 0.78, frontZ + b.faceDir * 1.68);
      houseGroup.add(jaaliRail);

      // Pitched Terracotta Roof + Terrace Parapet + Syntex Water Tank
      const roofPeak = new THREE.Mesh(
        new THREE.ConeGeometry(Math.max(b.w, roomD) * 0.68, 2.1, 4),
        terracottaMat,
      );
      roofPeak.rotation.y = Math.PI / 4;
      roofPeak.position.set(b.x, b.h + 1.25, roomCenterZ);
      roofPeak.castShadow = true;
      houseGroup.add(roofPeak);

      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 1.25, 14), tankMat);
      tank.position.set(b.x - b.w * 0.28, b.h + 0.85, backZ + b.faceDir * 1.4);
      tank.castShadow = true;
      houseGroup.add(tank);

      this.destructibles.push({
        id: `house-${hIdx}`,
        name: `House #${hIdx + 1}`,
        mesh: houseGroup,
        bodies: houseBodies,
        cx: b.x,
        cz: b.z,
        radius: Math.max(b.w, b.d) * 0.56,
        color: new THREE.Color(b.wall).getHex(),
        destroyed: false,
      });
    }
  }

  private buildTreesAndLamps(): void {
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x543723, roughness: 0.94 });
    const leafDeepMat = new THREE.MeshStandardMaterial({ color: 0x1e5628, roughness: 0.88 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x2c6b34, roughness: 0.84 });
    const leafHiMat = new THREE.MeshStandardMaterial({ color: 0x479445, roughness: 0.8 });
    const planterMat = new THREE.MeshStandardMaterial({ color: 0x9c8c79, roughness: 0.88 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x434a54, metalness: 0.65, roughness: 0.35 });

    const treeCoords: Array<[number, number]> = [
      [-14, -22], [14, -22], [-14, -38], [14, -38],
      [-20, 22], [20, 22], [-68, 22], [68, 22],
      [-68, -14], [68, -14], [-14, 52], [14, 52],
      [-14, 78], [14, 78], [-68, 68], [68, 68],
      [-34, 24], [34, 24], [-34, 4], [34, 4],
    ];

    for (const [tIdx, [x, z]] of treeCoords.entries()) {
      const treeGroup = new THREE.Group();
      this.group.add(treeGroup);

      const planter = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.25, 0.28, 10), planterMat);
      planter.position.set(x, 0.14, z);
      planter.receiveShadow = true;
      treeGroup.add(planter);

      // Flared root collar + main trunk + angled limbs
      const rootFlare = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.66, 0.7, 10), trunkMat);
      rootFlare.position.set(x, 0.35, z);
      treeGroup.add(rootFlare);

      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.44, 3.6, 10), trunkMat);
      trunk.position.set(x, 1.8, z);
      trunk.castShadow = true;
      treeGroup.add(trunk);

      const branchL = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.2, 1.7, 8), trunkMat);
      branchL.position.set(x - 0.52, 3.35, z + 0.25);
      branchL.rotation.z = 0.58;
      branchL.rotation.x = 0.22;
      treeGroup.add(branchL);

      const branchR = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.19, 1.6, 8), trunkMat);
      branchR.position.set(x + 0.55, 3.45, z - 0.25);
      branchR.rotation.z = -0.54;
      branchR.rotation.x = -0.2;
      treeGroup.add(branchR);

      // 5-cluster layered organic canopy (shaded base + mid + sunlit tips)
      const crownBase = new THREE.Mesh(new THREE.DodecahedronGeometry(2.05, 1), leafDeepMat);
      crownBase.position.set(x, 4.05, z);
      crownBase.scale.set(1.22, 0.72, 1.22);
      crownBase.castShadow = true;
      treeGroup.add(crownBase);

      const crownMain = new THREE.Mesh(new THREE.DodecahedronGeometry(1.75, 1), leafMat);
      crownMain.position.set(x + 0.4, 4.75, z + 0.25);
      crownMain.scale.set(1.12, 0.85, 1.12);
      crownMain.castShadow = true;
      treeGroup.add(crownMain);

      const crownTop = new THREE.Mesh(new THREE.DodecahedronGeometry(1.35, 1), leafHiMat);
      crownTop.position.set(x + 0.15, 5.65, z - 0.15);
      crownTop.castShadow = true;
      treeGroup.add(crownTop);

      const crownSideL = new THREE.Mesh(new THREE.DodecahedronGeometry(1.35, 1), leafMat);
      crownSideL.position.set(x - 1.05, 4.15, z + 0.55);
      crownSideL.castShadow = true;
      treeGroup.add(crownSideL);

      const crownSideR = new THREE.Mesh(new THREE.DodecahedronGeometry(1.25, 1), leafHiMat);
      crownSideR.position.set(x + 1.05, 4.35, z - 0.55);
      crownSideR.castShadow = true;
      treeGroup.add(crownSideR);

      const treeBody = this.physics.addStaticBox(x, 2.0, z, 0.9, 4.0, 0.9);
      this.destructibles.push({
        id: `tree-${tIdx}`,
        name: `Tree #${tIdx + 1}`,
        mesh: treeGroup,
        bodies: [treeBody],
        cx: x,
        cz: z,
        radius: 1.8,
        color: 0x2c6b34,
        destroyed: false,
      });
    }

    const lampCoords: Array<[number, number, number]> = [
      [-8.5, 28, 1], [8.5, 28, -1], [-8.5, 56, 1], [8.5, 56, -1],
      [-8.5, 84, 1], [8.5, 84, -1],
      [-26, 7.2, 0], [26, 7.2, 0], [-54, 7.2, 0], [54, 7.2, 0],
      [-26, 20.8, 0], [26, 20.8, 0], [-54, 20.8, 0], [54, 20.8, 0],
    ];

    for (const [x, z, armDir] of lampCoords) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 5.6, 10), poleMat);
      pole.position.set(x, 2.8, z);
      pole.castShadow = true;
      this.group.add(pole);

      const armX = armDir !== 0 ? x + armDir * 0.75 : x;
      const armZ = armDir === 0 ? z + (z < 14 ? 0.75 : -0.75) : z;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(armDir !== 0 ? 1.5 : 0.14, 0.12, armDir === 0 ? 1.5 : 0.14), poleMat);
      arm.position.set((x + armX) / 2, 5.55, (z + armZ) / 2);
      this.group.add(arm);

      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.28), this.lampBulbMat);
      bulb.position.set(armX, 5.46, armZ);
      this.group.add(bulb);

      this.physics.addStaticBox(x, 2.8, z, 0.35, 5.6, 0.35);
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

  private buildBoundaryWalls(): void {
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xb59c80,
      roughness: 0.9,
      bumpMap: this.stoneBump,
      bumpScale: 0.03,
    });
    const len = WORLD_HALF_SIZE * 2;
    const walls: Array<[number, number, number, number]> = [
      [0, -WORLD_HALF_SIZE, len, 1.5],
      [0, WORLD_HALF_SIZE, len, 1.5],
      [-WORLD_HALF_SIZE, 0, 1.5, len],
      // East wall split at z = 14 (z = 2..26) and z = 54 (z = 46..62) for Airport & Flyover access!
      [WORLD_HALF_SIZE, -59, 1.5, 122],
      [WORLD_HALF_SIZE, 36, 1.5, 20],
      [WORLD_HALF_SIZE, 91, 1.5, 58],
    ];

    for (const [x, z, w, d] of walls) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 3.2, d), wallMat);
      wall.position.set(x, 1.6, z);
      wall.receiveShadow = true;
      this.group.add(wall);
      this.physics.addStaticBox(x, 1.6, z, w, 3.2, d);
    }
  }
}
