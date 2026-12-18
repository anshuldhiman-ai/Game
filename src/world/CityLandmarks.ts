import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadGltfWithCache } from '../entities/vehicle/VehicleBuilders';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { STATIC_GROUPS } from '../physics/VehiclePhysics';
import type { DestructibleStructure } from './IndiaWorld';
import { makeAsphaltMaps, makeCobblestoneMaps, surfaceMaterial } from './RoadTextures';
import { wetTag } from './WetSurfaces';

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

/**
 * Creates a crisp CanvasTexture for signs, marquees, posters, and price pylons.
 */
function makeCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Three iconic GTA-style Indian city landmarks:
 * 1. Elevated Indian Metro Viaduct & Moving 3-Coach Metro Train along x = 100
 * 2. Raj Mandir Talkies (Art-Deco Bollywood Cinema) at (-56, 68) facing -Z
 * 3. Bharat Fuel Station (Petrol Pump) at (56, 68) facing -Z
 */
export class CityLandmarks {
  public readonly group = new THREE.Group();
  public readonly destructibles: DestructibleStructure[] = [];

  private physics: PhysicsWorld;
  private metroTrain!: THREE.Group;
  private metroTime = 0;

  // NHAI FASTag Toll Plaza state — multiple plazas, each with its own lanes.
  // Only the single nearest approached lane ever serves traffic, and it stays
  // CLOSED for a 10 s FASTag wait before the boom raises.
  private tollPlazas: Array<{
    x: number;
    z: number;
    lanes: Array<{ z: number; pivot: THREE.Group; angle: number; body: RAPIER.RigidBody; wait: number }>;
    beacons: THREE.Mesh[];
  }> = [];
  /** World positions of every plaza — GameApp charges FASTag tolls here. */
  public readonly tollPositions: Array<{ x: number; z: number }> = [];

  // Indian Railway Fatak & Express Train state
  private expressTrain!: THREE.Group;
  private fatakBarriers: THREE.Group[] = [];
  private fatakBarrierBodies: Array<{ body: RAPIER.RigidBody; x: number; z: number }> = [];
  private fatakLights: THREE.Mesh[] = [];
  private fatakBarrierAngle = Math.PI * 0.45; // starts open
  private expressTrainSpeedZ = 0;

  // Animated puddle water shader uniforms
  private puddleUniforms = {
    uPuddleTime: { value: 0 },
    uRippleOrigin: { value: new THREE.Vector3(278, 0, 48) },
    uRippleSpeed: { value: 0 },
  };
  private airportGlowMats: THREE.MeshStandardMaterial[] = [];

  public setNightMode(night: boolean): void {
    for (const m of this.airportGlowMats) {
      m.emissiveIntensity = night ? 3.8 : 0.45;
    }
  }

  constructor(physics: PhysicsWorld) {
    this.physics = physics;
    this.buildMetroViaduct(physics);
    this.buildRajMandirTalkies(physics);
    this.buildBharatFuelStation(physics);
    this.buildIndiaGatePlaza(physics);
    this.buildHighwayFlyover(physics);
    this.buildMarineDriveWaterfront(physics);
    this.buildAirportSpeedTrack(physics);
    this.buildAirportComplex(physics);
    this.buildTollPlaza(physics, -90, -180, 'toll-plaza');
    this.buildTollPlaza(physics, 60, 180, 'toll-plaza-south');
    this.buildTollPlaza(physics, 240, -360, 'toll-plaza-heritage');
    this.buildRailwayFatak(physics);
    this.buildNhaiGantries(physics);

    for (const d of this.destructibles) {
      mergeStaticMeshesByMaterial(d.mesh);
    }
    const skipSet = new Set<THREE.Object3D>([
      this.metroTrain,
      this.expressTrain,
      ...this.tollPlazas.flatMap((p) => p.lanes.map((l) => l.pivot)),
      ...this.fatakBarriers,
      ...this.tollPlazas.flatMap((p) => p.beacons),
      ...this.fatakLights,
      ...this.destructibles.map((d) => d.mesh),
    ]);
    mergeStaticMeshesByMaterial(this.group, skipSet);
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

  /**
   * Advances animated landmark elements (Metro train, Toll Plaza barriers, Railway Fatak & Express train).
   */
  public update(
    dt: number,
    focusPos?: THREE.Vector3,
    remotePositions?: THREE.Vector3[],
    focusSpeed = 0,
  ): void {
    this.metroTime += dt;
    this.puddleUniforms.uPuddleTime.value = this.metroTime;
    if (focusPos) {
      this.puddleUniforms.uRippleOrigin.value.copy(focusPos);
    }
    const targetSpeed = Math.min(1, Math.max(0, focusSpeed / 12));
    this.puddleUniforms.uRippleSpeed.value = THREE.MathUtils.lerp(
      this.puddleUniforms.uRippleSpeed.value,
      targetSpeed,
      Math.min(1, dt * 6),
    );
    // Smooth back-and-forth glide between z = -88 and z = +88 with gentle station dwell at ends
    const cycle = this.metroTime * 0.24;
    const raw = Math.sin(cycle);
    // Soft-clamp near +/-1 so the train slows smoothly at each end like a station stop
    const eased = Math.tanh(raw * 1.65) / Math.tanh(1.65);
    this.metroTrain.position.z = eased * 88;

    this.updateTollPlaza(dt, focusPos, remotePositions);
    this.updateRailwayFatak(dt);
  }

  // ---------------------------------------------------------------------------
  // 1. Elevated Indian Metro Viaduct & Moving Metro Train (x = 100, z = -110..110)
  // ---------------------------------------------------------------------------
  private buildMetroViaduct(physics: PhysicsWorld): void {
    const viaduct = new THREE.Group();
    const x = 100;

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0xb8b5ad,
      roughness: 0.88,
      metalness: 0.05,
    });
    const darkConcreteMat = new THREE.MeshStandardMaterial({
      color: 0x7d7b75,
      roughness: 0.92,
      metalness: 0.05,
    });
    const metroBlueAccentMat = new THREE.MeshStandardMaterial({
      color: 0x0b66c3,
      roughness: 0.45,
      metalness: 0.15,
    });
    const railMat = new THREE.MeshStandardMaterial({
      color: 0x454a52,
      roughness: 0.35,
      metalness: 0.85,
    });

    // Pier Z positions carefully avoid cross-roads at z = -104, z = 14, and z = 96
    const pierZs = [-110, -88, -66, -44, -22, 0, 30, 52, 74, 110];
    const pierGeo = new THREE.BoxGeometry(1.8, 7.0, 1.8);
    const plinthGeo = new THREE.BoxGeometry(2.4, 0.6, 2.4);
    const capGeo = new THREE.BoxGeometry(5.2, 0.7, 2.2);

    for (const pz of pierZs) {
      const plinth = new THREE.Mesh(plinthGeo, darkConcreteMat);
      plinth.position.set(x, 0.3, pz);
      plinth.receiveShadow = true;
      viaduct.add(plinth);

      const pier = new THREE.Mesh(pierGeo, concreteMat);
      pier.position.set(x, 3.8, pz);
      pier.castShadow = true;
      pier.receiveShadow = true;
      viaduct.add(pier);

      const cap = new THREE.Mesh(capGeo, concreteMat);
      cap.position.set(x, 7.15, pz);
      cap.castShadow = true;
      cap.receiveShadow = true;
      viaduct.add(cap);

      // Ground-level collider for each concrete pier
      physics.addStaticBox(x, 3.75, pz, 2.0, 7.5, 2.0);
    }

    // Drivable Flyover Access Road INSIDE the map joining 2 km Airport Track (x=135) -> Ramp (x=108, z=54..92) -> Metro Train Deck (x=100, z=92..110)
    const rampH = 7.8;
    const rampZLen = 38;
    const rampHyp = Math.hypot(rampZLen, rampH);
    const rampPitch = -Math.atan2(rampH, rampZLen);
    const rampAsphalt = surfaceMaterial(makeAsphaltMaps(), { repeatX: 1, repeatY: 3 });

    // Ground connector road joining City East Road (x=82) -> Flyover Ramp (x=108) -> 2 km Airport Track (x=135) at z=54
    const airportJoin = new THREE.Mesh(new THREE.PlaneGeometry(58, 9), rampAsphalt);
    airportJoin.rotation.x = -Math.PI / 2;
    airportJoin.position.set(109, 0.052, 54);
    airportJoin.receiveShadow = true;
    viaduct.add(airportJoin);

    // Rising ramp from z=54 (y=0) up to z=92 (y=7.8) at x=108
    const accessRamp = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.55, rampHyp), rampAsphalt);
    accessRamp.position.set(108, rampH / 2 - 0.28, 54 + rampZLen / 2);
    accessRamp.rotation.x = rampPitch;
    accessRamp.castShadow = true;
    accessRamp.receiveShadow = true;
    viaduct.add(accessRamp);
    physics.addStaticBoxPitch(108, rampH / 2 - 0.28, 54 + rampZLen / 2, 6.2, 0.55, rampHyp, rampPitch);

    // Elevated bridge platform joining top of ramp (x=108, z=92..108) onto Metro Train Deck (x=100, y=7.8)
    const topBridge = new THREE.Mesh(new THREE.BoxGeometry(14, 0.6, 16), rampAsphalt);
    topBridge.position.set(104, 7.8, 100);
    topBridge.castShadow = true;
    topBridge.receiveShadow = true;
    viaduct.add(topBridge);
    physics.addStaticBox(104, 7.8, 100, 14, 0.6, 16);

    // Elevated deck (z = -110 to +110 => length 220m, y = 7.5 to 8.1)
    const deckLength = 220;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.6, deckLength), concreteMat);
    deck.position.set(x, 7.8, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    viaduct.add(deck);
    physics.addStaticBox(x, 7.8, 0, 5.4, 0.6, deckLength);

    // Side parapet walls + Indian Metro blue stripe
    const parapetGeo = new THREE.BoxGeometry(0.28, 0.85, deckLength);
    const stripeGeo = new THREE.BoxGeometry(0.06, 0.25, deckLength);
    for (const side of [-1, 1]) {
      const parapet = new THREE.Mesh(parapetGeo, concreteMat);
      parapet.position.set(x + side * 2.56, 8.45, 0);
      parapet.castShadow = true;
      viaduct.add(parapet);

      const stripe = new THREE.Mesh(stripeGeo, metroBlueAccentMat);
      stripe.position.set(x + side * 2.71, 8.35, 0);
      viaduct.add(stripe);
    }

    // Track bed & twin steel rails
    const ballast = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.14, deckLength), darkConcreteMat);
    ballast.position.set(x, 8.17, 0);
    viaduct.add(ballast);

    const railGeo = new THREE.BoxGeometry(0.12, 0.12, deckLength);
    for (const offset of [-0.75, 0.75]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(x + offset, 8.28, 0);
      viaduct.add(rail);
    }

    // Moving 3-Coach Metro Train
    this.metroTrain = this.buildMetroTrain();
    this.metroTrain.position.set(x, 8.34, 0);
    viaduct.add(this.metroTrain);

    this.group.add(viaduct);
  }

  private buildMetroTrain(): THREE.Group {
    const train = new THREE.Group();

    const silverMat = new THREE.MeshStandardMaterial({
      color: 0xdce3ea,
      roughness: 0.28,
      metalness: 0.72,
    });
    const blueStripeMat = new THREE.MeshStandardMaterial({
      color: 0x0074d9,
      roughness: 0.32,
      metalness: 0.35,
    });
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x132233,
      roughness: 0.15,
      metalness: 0.8,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x8e969e,
      roughness: 0.6,
      metalness: 0.3,
    });
    const bogieMat = new THREE.MeshStandardMaterial({
      color: 0x24282e,
      roughness: 0.85,
      metalness: 0.4,
    });
    const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff4c2 });
    const taillightMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a });

    const coachLength = 12.0;
    const coachGap = 0.6;
    const coachSpacing = coachLength + coachGap;

    const bodyGeo = new THREE.BoxGeometry(2.7, 2.55, coachLength);
    const stripeGeo = new THREE.BoxGeometry(2.74, 0.42, coachLength + 0.02);
    const windowStripGeo = new THREE.BoxGeometry(2.73, 0.78, coachLength - 1.2);
    const acGeo = new THREE.BoxGeometry(1.5, 0.28, 3.2);
    const bogieGeo = new THREE.BoxGeometry(2.1, 0.45, 2.4);
    const gangwayGeo = new THREE.BoxGeometry(2.1, 2.1, coachGap + 0.15);

    for (let i = -1; i <= 1; i++) {
      const cz = i * coachSpacing;
      const coach = new THREE.Group();
      coach.position.z = cz;

      const body = new THREE.Mesh(bodyGeo, silverMat);
      body.position.y = 1.65;
      body.castShadow = true;
      coach.add(body);

      const stripe = new THREE.Mesh(stripeGeo, blueStripeMat);
      stripe.position.y = 1.05;
      coach.add(stripe);

      const windows = new THREE.Mesh(windowStripGeo, windowMat);
      windows.position.y = 1.88;
      coach.add(windows);

      // Roof AC pods
      for (const acZ of [-3.2, 3.2]) {
        const ac = new THREE.Mesh(acGeo, roofMat);
        ac.position.set(0, 3.06, acZ);
        coach.add(ac);
      }

      // Bogies
      for (const bz of [-3.8, 3.8]) {
        const bogie = new THREE.Mesh(bogieGeo, bogieMat);
        bogie.position.set(0, 0.22, bz);
        coach.add(bogie);
      }

      // End cab windshields & lights on outer coaches
      if (i !== 0) {
        const dir = i; // -1 or +1
        const windshield = new THREE.Mesh(
          new THREE.BoxGeometry(2.2, 0.95, 0.12),
          windowMat,
        );
        windshield.position.set(0, 1.95, dir * (coachLength / 2 + 0.02));
        coach.add(windshield);

        const noseTrim = new THREE.Mesh(
          new THREE.BoxGeometry(2.68, 0.5, 0.2),
          blueStripeMat,
        );
        noseTrim.position.set(0, 0.95, dir * (coachLength / 2 + 0.04));
        coach.add(noseTrim);

        const lightMat = dir > 0 ? headlightMat : taillightMat;
        const lampGeo = new THREE.BoxGeometry(0.32, 0.18, 0.08);
        for (const lx of [-0.85, 0.85]) {
          const lamp = new THREE.Mesh(lampGeo, lightMat);
          lamp.position.set(lx, 0.82, dir * (coachLength / 2 + 0.11));
          coach.add(lamp);
        }
      }

      train.add(coach);
    }

    // Articulated gangways between coaches
    for (const gz of [-coachSpacing / 2, coachSpacing / 2]) {
      const gangway = new THREE.Mesh(gangwayGeo, bogieMat);
      gangway.position.set(0, 1.6, gz);
      train.add(gangway);
    }

    return train;
  }

  // ---------------------------------------------------------------------------
  // 2. Raj Mandir Talkies (Bollywood Cinema) at (-56, 68) facing -Z
  // ---------------------------------------------------------------------------
  private buildRajMandirTalkies(physics: PhysicsWorld): void {
    const cinema = new THREE.Group();
    const cinemaBodies: RAPIER.RigidBody[] = [];
    const cx = -56;
    const cz = 69;

    const creamMat = new THREE.MeshStandardMaterial({
      color: 0xf4e7d1,
      roughness: 0.72,
      metalness: 0.04,
    });
    const magentaMat = new THREE.MeshStandardMaterial({
      color: 0xb8146b,
      roughness: 0.45,
      metalness: 0.12,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd9a432,
      roughness: 0.35,
      metalness: 0.65,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x2b1d28,
      roughness: 0.7,
      metalness: 0.2,
    });

    // Main auditorium hall (22m wide x 11m tall x 16m deep, z = 61..77)
    const hall = new THREE.Mesh(new THREE.BoxGeometry(22, 11, 16), creamMat);
    hall.position.set(cx, 5.5, cz);
    hall.castShadow = true;
    hall.receiveShadow = true;
    cinema.add(hall);
    cinemaBodies.push(physics.addStaticBox(cx, 5.5, cz, 22, 11, 16));

    // Art-Deco stepped crown tower on front (-Z side, z = 61.5)
    const crownBase = new THREE.Mesh(new THREE.BoxGeometry(11, 3.2, 2.2), magentaMat);
    crownBase.position.set(cx, 12.6, 61.8);
    crownBase.castShadow = true;
    cinema.add(crownBase);

    const crownTop = new THREE.Mesh(new THREE.BoxGeometry(6.4, 2.4, 1.8), creamMat);
    crownTop.position.set(cx, 15.2, 61.8);
    crownTop.castShadow = true;
    cinema.add(crownTop);

    const finial = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.0, 1.0), goldMat);
    finial.position.set(cx, 17.3, 61.8);
    cinema.add(finial);

    // Art-Deco vertical magenta & gold pilasters on the -Z facade
    const pilasterGeo = new THREE.BoxGeometry(0.9, 10.6, 0.5);
    for (const px of [-9.5, -5.2, 5.2, 9.5]) {
      const pilaster = new THREE.Mesh(pilasterGeo, magentaMat);
      pilaster.position.set(cx + px, 5.4, 60.85);
      cinema.add(pilaster);
    }

    // Horizontal magenta parapet band
    const topBand = new THREE.Mesh(new THREE.BoxGeometry(22.4, 0.9, 16.4), magentaMat);
    topBand.position.set(cx, 10.7, cz);
    cinema.add(topBand);

    // Glowing Neon Marquee ("RAJ MANDIR TALKIES") projecting out at -Z
    const marqueeBox = new THREE.Mesh(new THREE.BoxGeometry(13.5, 2.4, 2.6), darkTrimMat);
    marqueeBox.position.set(cx, 5.8, 59.6);
    marqueeBox.castShadow = true;
    cinema.add(marqueeBox);

    const marqueeTex = makeCanvasTexture(1024, 256, (ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#3a0628');
      grad.addColorStop(0.5, '#6b0a46');
      grad.addColorStop(1, '#3a0628');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Glowing bulb border
      ctx.strokeStyle = '#ffd54f';
      ctx.lineWidth = 10;
      ctx.strokeRect(10, 10, w - 20, h - 20);

      ctx.fillStyle = '#ffeb3b';
      ctx.font = 'bold 78px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = '#ff4081';
      ctx.shadowBlur = 18;
      ctx.fillText('RAJ MANDIR TALKIES', w / 2, h * 0.44);

      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ff80ab';
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText('★ NOW SHOWING • HOUSEFULL ★', w / 2, h * 0.78);
    });

    const marqueeSign = new THREE.Mesh(
      new THREE.PlaneGeometry(12.8, 2.0),
      new THREE.MeshBasicMaterial({ map: marqueeTex }),
    );
    marqueeSign.position.set(cx, 5.8, 58.28);
    marqueeSign.rotation.y = Math.PI; // Face -Z
    cinema.add(marqueeSign);

    // Entrance canopy & red carpet steps at -Z
    const carpet = new THREE.Mesh(
      new THREE.BoxGeometry(6.8, 0.12, 4.2),
      new THREE.MeshStandardMaterial({ color: 0xa81028, roughness: 0.85 }),
    );
    carpet.position.set(cx, 0.06, 58.9);
    carpet.receiveShadow = true;
    cinema.add(carpet);

    const doors = new THREE.Mesh(new THREE.BoxGeometry(5.6, 3.4, 0.3), goldMat);
    doors.position.set(cx, 1.7, 60.9);
    cinema.add(doors);

    // Ticket Booth in front-left plaza
    const boothX = cx - 6.8;
    const boothZ = 58.6;
    const boothBody = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.8, 2.2), creamMat);
    boothBody.position.set(boothX, 1.4, boothZ);
    boothBody.castShadow = true;
    cinema.add(boothBody);
    cinemaBodies.push(physics.addStaticBox(boothX, 1.4, boothZ, 2.6, 2.8, 2.2));

    const boothRoof = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.35, 2.6), magentaMat);
    boothRoof.position.set(boothX, 2.95, boothZ);
    cinema.add(boothRoof);

    const boothGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 1.0, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x263849, roughness: 0.15, metalness: 0.6 }),
    );
    boothGlass.position.set(boothX, 1.65, boothZ - 1.12);
    cinema.add(boothGlass);

    // 4 Colorful Bollywood-style Movie Poster Frames on the -Z facade
    const posters: Array<{ title: string; bg1: string; bg2: string; accent: string; xOffset: number }> = [
      { title: 'DILWALE 3D', bg1: '#e65100', bg2: '#ad1457', accent: '#ffeb3b', xOffset: -7.5 },
      { title: 'MUMBAI EXPRESS', bg1: '#0277bd', bg2: '#1a237e', accent: '#ff9800', xOffset: -3.7 },
      { title: 'SHOLAY RETURNS', bg1: '#b71c1c', bg2: '#4a148c', accent: '#ffd54f', xOffset: 3.7 },
      { title: 'DESI HERO', bg1: '#00695c', bg2: '#1b5e20', accent: '#ff5252', xOffset: 7.5 },
    ];

    const frameGeo = new THREE.BoxGeometry(2.1, 2.9, 0.16);
    const posterPlaneGeo = new THREE.PlaneGeometry(1.75, 2.55);

    for (const p of posters) {
      const frame = new THREE.Mesh(frameGeo, goldMat);
      frame.position.set(cx + p.xOffset, 2.5, 60.92);
      cinema.add(frame);

      const tex = makeCanvasTexture(256, 384, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, p.bg1);
        g.addColorStop(1, p.bg2);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Starburst graphic
        ctx.fillStyle = p.accent;
        ctx.beginPath();
        ctx.arc(w / 2, h * 0.42, 68, 0, Math.PI * 2);
        ctx.fill();

        // Hero silhouette
        ctx.fillStyle = '#160d18';
        ctx.beginPath();
        ctx.arc(w / 2, h * 0.36, 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(w / 2 - 34, h * 0.44, 68, 86);

        // Title banner
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(10, h * 0.72, w - 20, 76);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 26px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.title, w / 2, h * 0.82);
      });

      const posterMesh = new THREE.Mesh(
        posterPlaneGeo,
        new THREE.MeshBasicMaterial({ map: tex }),
      );
      posterMesh.position.set(cx + p.xOffset, 2.5, 60.83);
      posterMesh.rotation.y = Math.PI; // Face -Z
      cinema.add(posterMesh);
    }

    this.group.add(cinema);
    this.destructibles.push({
      id: 'raj-mandir-talkies',
      name: 'Raj Mandir Talkies',
      mesh: cinema,
      bodies: cinemaBodies,
      cx,
      cz,
      radius: 15,
      color: 0xb8146b,
      destroyed: false,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Bharat Fuel Station (Petrol Pump) at (56, 68) facing -Z
  // ---------------------------------------------------------------------------
  private buildBharatFuelStation(physics: PhysicsWorld): void {
    const station = new THREE.Group();
    const fuelBodies: RAPIER.RigidBody[] = [];
    const sx = 56;
    const sz = 68;

    const orangeMat = new THREE.MeshStandardMaterial({
      color: 0xf36c13,
      roughness: 0.4,
      metalness: 0.15,
    });
    const blueMat = new THREE.MeshStandardMaterial({
      color: 0x0b4ea2,
      roughness: 0.4,
      metalness: 0.2,
    });
    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf2f4f7,
      roughness: 0.55,
      metalness: 0.1,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xc2c8d1,
      roughness: 0.35,
      metalness: 0.75,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x8f9296,
      roughness: 0.9,
    });

    // Forecourt concrete pad
    const pad = new THREE.Mesh(new THREE.BoxGeometry(24, 0.1, 18), concreteMat);
    pad.position.set(sx, 0.05, sz);
    pad.receiveShadow = true;
    station.add(pad);

    // Bright orange-and-blue canopy (y = 5.4 to 6.5)
    const canopyRoof = new THREE.Mesh(new THREE.BoxGeometry(20, 0.6, 12), whiteMat);
    canopyRoof.position.set(sx, 5.7, sz - 1);
    canopyRoof.castShadow = true;
    station.add(canopyRoof);

    const fasciaOrange = new THREE.Mesh(new THREE.BoxGeometry(20.3, 0.55, 12.3), orangeMat);
    fasciaOrange.position.set(sx, 6.25, sz - 1);
    station.add(fasciaOrange);

    const fasciaBlue = new THREE.Mesh(new THREE.BoxGeometry(20.3, 0.35, 12.3), blueMat);
    fasciaBlue.position.set(sx, 5.8, sz - 1);
    station.add(fasciaBlue);

    // Canopy front branding sign facing -Z
    const brandTex = makeCanvasTexture(1024, 192, (ctx, w, h) => {
      ctx.fillStyle = '#0b4ea2';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f36c13';
      ctx.fillRect(0, 0, w, 28);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 82px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BHARAT PETROLEUM', w / 2, h * 0.58);
    });
    const brandSign = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 1.35),
      new THREE.MeshBasicMaterial({ map: brandTex }),
    );
    brandSign.position.set(sx, 6.05, sz - 7.18);
    brandSign.rotation.y = Math.PI; // Face -Z
    station.add(brandSign);

    // 4 Steel canopy pillars with physics colliders
    const pillarGeo = new THREE.CylinderGeometry(0.28, 0.32, 5.5, 12);
    const pillarPositions: Array<[number, number]> = [
      [sx - 7.5, sz - 4.5],
      [sx + 7.5, sz - 4.5],
      [sx - 7.5, sz + 2.5],
      [sx + 7.5, sz + 2.5],
    ];
    for (const [px, pz] of pillarPositions) {
      const pillar = new THREE.Mesh(pillarGeo, steelMat);
      pillar.position.set(px, 2.75, pz);
      pillar.castShadow = true;
      station.add(pillar);
      fuelBodies.push(physics.addStaticBox(px, 2.75, pz, 0.7, 5.5, 0.7));
    }

    // 4 Fuel dispenser islands arranged in 2 rows x 2 columns
    const islandGeo = new THREE.BoxGeometry(3.2, 0.24, 1.5);
    const pumpBodyGeo = new THREE.BoxGeometry(0.75, 1.75, 0.55);
    const pumpTopGeo = new THREE.BoxGeometry(0.82, 0.35, 0.62);
    const screenMat = new THREE.MeshBasicMaterial({ color: 0x7eff9e });
    const screenGeo = new THREE.PlaneGeometry(0.46, 0.28);
    const statusGreenMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    const statusAmberMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const statusLedGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 10);
    const statusStripGeo = new THREE.BoxGeometry(0.54, 0.07, 0.58);

    const islandCoords: Array<[number, number]> = [
      [sx - 3.6, sz - 3.2],
      [sx + 3.6, sz - 3.2],
      [sx - 3.6, sz + 0.8],
      [sx + 3.6, sz + 0.8],
    ];

    for (const [ix, iz] of islandCoords) {
      const island = new THREE.Mesh(islandGeo, concreteMat);
      island.position.set(ix, 0.12, iz);
      island.receiveShadow = true;
      station.add(island);
      fuelBodies.push(physics.addStaticBox(ix, 0.9, iz, 3.2, 1.8, 1.5));

      // Two fuel pumps per island
      for (const offset of [-0.8, 0.8]) {
        const pump = new THREE.Mesh(pumpBodyGeo, whiteMat);
        pump.position.set(ix + offset, 1.1, iz);
        pump.castShadow = true;
        station.add(pump);

        const cap = new THREE.Mesh(pumpTopGeo, orangeMat);
        cap.position.set(ix + offset, 2.05, iz);
        station.add(cap);

        // Glowing green/amber pump status indicator lights
        const greenBeacon = new THREE.Mesh(statusLedGeo, statusGreenMat);
        greenBeacon.position.set(ix + offset - 0.18, 2.29, iz);
        station.add(greenBeacon);

        const amberBeacon = new THREE.Mesh(statusLedGeo, statusAmberMat);
        amberBeacon.position.set(ix + offset + 0.18, 2.29, iz);
        station.add(amberBeacon);

        const statusStrip = new THREE.Mesh(
          statusStripGeo,
          offset < 0 ? statusGreenMat : statusAmberMat,
        );
        statusStrip.position.set(ix + offset, 1.82, iz);
        station.add(statusStrip);

        const screen = new THREE.Mesh(screenGeo, screenMat);
        screen.position.set(ix + offset, 1.45, iz - 0.285);
        screen.rotation.y = Math.PI;
        station.add(screen);
      }
    }

    // Attendant office / convenience kiosk at the back (+Z)
    const kioskX = sx;
    const kioskZ = sz + 6.4;
    const kiosk = new THREE.Mesh(new THREE.BoxGeometry(10, 3.6, 4.2), whiteMat);
    kiosk.position.set(kioskX, 1.8, kioskZ);
    kiosk.castShadow = true;
    kiosk.receiveShadow = true;
    station.add(kiosk);
    fuelBodies.push(physics.addStaticBox(kioskX, 1.8, kioskZ, 10, 3.6, 4.2));

    const kioskTrim = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.65, 4.4), orangeMat);
    kioskTrim.position.set(kioskX, 3.45, kioskZ);
    station.add(kioskTrim);

    // Glowing Price Pylon ("PETROL ₹96.5 • DIESEL ₹89.2") near front-left corner
    const pylonX = sx - 10.6;
    const pylonZ = sz - 7.6;
    const pylonPole = new THREE.Mesh(new THREE.BoxGeometry(1.1, 6.2, 0.7), blueMat);
    pylonPole.position.set(pylonX, 3.1, pylonZ);
    pylonPole.castShadow = true;
    station.add(pylonPole);
    fuelBodies.push(physics.addStaticBox(pylonX, 3.1, pylonZ, 1.2, 6.2, 0.8));

    const pylonBoard = new THREE.Mesh(new THREE.BoxGeometry(3.8, 2.6, 0.5), blueMat);
    pylonBoard.position.set(pylonX, 4.8, pylonZ);
    pylonBoard.castShadow = true;
    station.add(pylonBoard);

    const priceTex = makeCanvasTexture(512, 340, (ctx, w, h) => {
      ctx.fillStyle = '#0a1930';
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = '#f36c13';
      ctx.fillRect(0, 0, w, 68);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 30px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BHARAT PETROLEUM', w / 2, 35);

      ctx.strokeStyle = '#1e4b8f';
      ctx.lineWidth = 6;
      ctx.strokeRect(8, 76, w - 16, h - 84);

      ctx.fillStyle = '#76ff03';
      ctx.font = 'bold 42px monospace';
      ctx.fillText('PETROL ₹96.5', w / 2, 148);

      ctx.fillStyle = '#ffea00';
      ctx.fillText('DIESEL ₹89.2', w / 2, 232);

      ctx.fillStyle = '#90caf9';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('24 HRS OPEN • AIR & PUCC', w / 2, 298);
    });

    const priceFront = new THREE.Mesh(
      new THREE.PlaneGeometry(3.55, 2.35),
      new THREE.MeshBasicMaterial({ map: priceTex }),
    );
    priceFront.position.set(pylonX, 4.8, pylonZ - 0.26);
    priceFront.rotation.y = Math.PI; // Face -Z
    station.add(priceFront);

    this.group.add(station);
    this.destructibles.push({
      id: 'bharat-petroleum',
      name: 'Bharat Petroleum Station',
      mesh: station,
      bodies: fuelBodies,
      cx: sx,
      cz: sz,
      radius: 14,
      color: 0xf36c13,
      destroyed: false,
    });
  }

  // ---------------------------------------------------------------------------
  // 4. India Gate • Rajpath Plaza (0, 0, 122) — Driveable Central Arch
  // ---------------------------------------------------------------------------
  private buildIndiaGatePlaza(physics: PhysicsWorld): void {
    const gz = 122;
    const gate = new THREE.Group();
    const gateBodies: RAPIER.RigidBody[] = [];

    const buffMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xd8be94, roughness: 0.84 }), 'stone');
    const buffLightMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xe6d2ae, roughness: 0.8 }), 'stone');
    const redStoneMat = wetTag(new THREE.MeshStandardMaterial({ color: 0x9c4a3c, roughness: 0.88 }), 'stone');
    const darkStoneMat = wetTag(new THREE.MeshStandardMaterial({ color: 0x73634b, roughness: 0.9 }), 'stone');

    // Stepped Rajpath sandstone terrace
    const base1 = new THREE.Mesh(new THREE.BoxGeometry(30, 0.35, 16), redStoneMat);
    base1.position.set(0, 0.175, gz);
    base1.receiveShadow = true;
    gate.add(base1);

    const base2 = new THREE.Mesh(new THREE.BoxGeometry(25, 0.35, 12), buffMat);
    base2.position.set(0, 0.52, gz);
    base2.receiveShadow = true;
    gate.add(base2);

    // Two massive side piers leaving a 7.4m wide drivable central arch!
    const pierW = 6.8;
    const pierH = 16.5;
    const pierD = 7.4;
    const pierOffsetX = 7.1; // Inner gap = 2 * 7.1 - 6.8 = 7.4m clear road

    for (const side of [-1, 1]) {
      const px = side * pierOffsetX;
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(pierW + 0.6, 2.2, pierD + 0.6), redStoneMat);
      plinth.position.set(px, 1.1, gz);
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      gate.add(plinth);

      const pier = new THREE.Mesh(new THREE.BoxGeometry(pierW, pierH - 2.2, pierD), buffMat);
      pier.position.set(px, 2.2 + (pierH - 2.2) / 2, gz);
      pier.castShadow = true;
      pier.receiveShadow = true;
      gate.add(pier);

      gateBodies.push(physics.addStaticBox(px, pierH / 2, gz, pierW + 0.5, pierH, pierD + 0.5));

      // Decorative recessed side arch niche
      const niche = new THREE.Mesh(new THREE.BoxGeometry(0.25, 7.5, 3.2), darkStoneMat);
      niche.position.set(px + side * (pierW / 2 + 0.02), 5.6, gz);
      gate.add(niche);
    }

    // Central arch bridge & keystone lintel above 11m clearance
    const archLint = new THREE.Mesh(new THREE.BoxGeometry(21.4, 5.2, pierD + 0.4), buffMat);
    archLint.position.set(0, 14.4, gz);
    archLint.castShadow = true;
    archLint.receiveShadow = true;
    gate.add(archLint);

    // Cornice molding
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(22.4, 0.85, pierD + 1.2), buffLightMat);
    cornice.position.set(0, 17.3, gz);
    cornice.castShadow = true;
    gate.add(cornice);

    // Attic frieze with "INDIA   MCMXIV   MCMXIX"
    const atticH = 3.8;
    const attic = new THREE.Mesh(new THREE.BoxGeometry(19.2, atticH, pierD - 0.6), buffMat);
    attic.position.set(0, 19.6, gz);
    attic.castShadow = true;
    gate.add(attic);

    const atticTex = makeCanvasTexture(1024, 200, (ctx, w, h) => {
      ctx.fillStyle = '#dcc59c';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#cbb288';
      ctx.fillRect(0, 0, w, 14);
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#6f5a3c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 96px Georgia, serif';
      ctx.fillText('INDIA', w / 2, h * 0.52);
      ctx.font = 'bold 38px Georgia, serif';
      ctx.fillText('MCMXIV', w * 0.16, h * 0.52);
      ctx.fillText('MCMXIX', w * 0.84, h * 0.52);
    });

    for (const dir of [-1, 1]) {
      const sign = new THREE.Mesh(
        new THREE.PlaneGeometry(17.5, 3.3),
        new THREE.MeshBasicMaterial({ map: atticTex }),
      );
      sign.position.set(0, 19.6, gz + dir * ((pierD - 0.6) / 2 + 0.04));
      if (dir < 0) sign.rotation.y = Math.PI;
      gate.add(sign);
    }

    // Stepped crown & shallow sandstone dome
    let crownY = 21.6;
    for (const [cw, ch, cd] of [
      [15.5, 1.2, 5.8],
      [11.0, 1.0, 4.8],
      [7.2, 0.9, 4.0],
    ] as const) {
      const tier = new THREE.Mesh(new THREE.BoxGeometry(cw, ch, cd), buffLightMat);
      tier.position.set(0, crownY + ch / 2, gz);
      tier.castShadow = true;
      gate.add(tier);
      crownY += ch;
    }

    const topDome = new THREE.Mesh(
      new THREE.SphereGeometry(2.6, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
      buffLightMat,
    );
    topDome.position.set(0, crownY - 0.2, gz);
    gate.add(topDome);

    // Amar Jawan Jyoti Memorial Plinth (placed on side terrace so central road stays clear)
    const jyotiZ = gz - 11.5;
    const jyotiX = -11.5;
    const jyotiBase = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.9, 3.0), redStoneMat);
    jyotiBase.position.set(jyotiX, 0.45, jyotiZ);
    jyotiBase.castShadow = true;
    gate.add(jyotiBase);
    gateBodies.push(physics.addStaticBox(jyotiX, 0.45, jyotiZ, 3.0, 0.9, 3.0));

    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.75, 10),
      new THREE.MeshBasicMaterial({ color: 0xffaa22 }),
    );
    flame.position.set(jyotiX, 1.3, jyotiZ);
    gate.add(flame);

    this.group.add(gate);
    this.destructibles.push({
      id: 'india-gate',
      name: 'India Gate',
      mesh: gate,
      bodies: gateBodies,
      cx: 0,
      cz: gz,
      radius: 13,
      color: 0xd8be94,
      destroyed: false,
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Elevated Highway Flyover (x = -96, clear of West Perimeter Road at x = -82)
  // ---------------------------------------------------------------------------
  private buildHighwayFlyover(physics: PhysicsWorld): void {
    const fx = -96;
    const deckY = 5.4;
    const deckW = 9.2;
    const deckLen = 84; // z = -42 .. +42
    const rampLen = 28;
    const rampAngle = Math.atan2(deckY, rampLen);
    const rampHyp = Math.hypot(rampLen, deckY);

    const asphaltMat = wetTag(new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.85 }), 'road');
    const concreteMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xbab6ae, roughness: 0.88 }), 'stone');
    const yellowStripeMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.7 }), 'paint');

    // Flat elevated deck
    const deck = new THREE.Mesh(new THREE.BoxGeometry(deckW, 0.65, deckLen), asphaltMat);
    deck.position.set(fx, deckY - 0.325, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    this.group.add(deck);
    physics.addStaticBox(fx, deckY - 0.325, 0, deckW, 0.65, deckLen);

    // Center dashed yellow line on flyover
    for (let z = -36; z <= 36; z += 6) {
      const dash = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.03, 3.0), yellowStripeMat);
      dash.position.set(fx, deckY + 0.015, z);
      this.group.add(dash);
    }

    // Side concrete Jersey barriers on the flat deck
    for (const side of [-1, 1]) {
      const bx = fx + side * (deckW / 2 - 0.25);
      const barrier = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.9, deckLen), concreteMat);
      barrier.position.set(bx, deckY + 0.45, 0);
      barrier.castShadow = true;
      this.group.add(barrier);
      physics.addStaticBox(bx, deckY + 0.45, 0, 0.45, 0.9, deckLen);
    }

    // Support pillars under the flyover (straddling Kartavya Path West z = 7..21 cleanly)
    for (const pz of [-34, 3, 25, 36]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.1, deckY - 0.5, 12), concreteMat);
      col.position.set(fx, (deckY - 0.5) / 2, pz);
      col.castShadow = true;
      this.group.add(col);
      physics.addStaticBox(fx, (deckY - 0.5) / 2, pz, 1.9, deckY - 0.5, 1.9);
    }

    // North (-Z) and South (+Z) entry/exit ramps (sunk slightly at ground end for seamless roll-on)
    for (const dir of [-1, 1]) {
      const rampCenterZ = dir * (deckLen / 2 + rampLen / 2 - 0.4);
      const pitch = dir > 0 ? rampAngle : -rampAngle;
      const ramp = new THREE.Mesh(new THREE.BoxGeometry(deckW, 0.6, rampHyp), asphaltMat);
      ramp.position.set(fx, deckY / 2 - 0.36, rampCenterZ);
      ramp.rotation.x = pitch;
      ramp.castShadow = true;
      ramp.receiveShadow = true;
      this.group.add(ramp);
      physics.addStaticBoxPitch(fx, deckY / 2 - 0.36, rampCenterZ, deckW, 0.6, rampHyp, pitch);
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Marine Drive / Yamuna Waterfront, Bridge Causeway, Palms & Lamps (x = -194..-246)
  // ---------------------------------------------------------------------------
  private buildMarineDriveWaterfront(physics: PhysicsWorld): void {
    const seaMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b4f7a,
      roughness: 0.14,
      metalness: 0.15,
      clearcoat: 0.85,
    });
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(48, 436), seaMat);
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(-222, 0.04, 0);
    sea.receiveShadow = true;
    this.group.add(sea);

    // Coastal promenade walkway along x = -195.5 (just west of West Outer Ring at x = -180)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xc2b8a3, roughness: 0.88 });
    const promenade = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.45, 436), wallMat);
    promenade.position.set(-195.5, 0.225, 0);
    promenade.receiveShadow = true;
    this.group.add(promenade);

    // Seawall split cleanly at z = 10..18 for the Waterfront Bridge / Causeway at z = 14
    const seawallSegments: Array<[number, number]> = [
      [-104, 228], // z = -218 .. 10
      [118, 200],  // z = 18 .. 218
    ];
    for (const [sz, slen] of seawallSegments) {
      const seawall = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.05, slen), wallMat);
      seawall.position.set(-198.2, 0.525, sz);
      seawall.castShadow = true;
      this.group.add(seawall);
      physics.addStaticBox(-198.2, 0.525, sz, 0.65, 1.05, slen);
    }

    // Waterfront Bridge / Causeway & Viewing Deck at z = 14 (x = -198 .. -218)
    const deckAsphalt = surfaceMaterial(makeAsphaltMaps(), { repeatX: 1, repeatY: 2 });
    const causeway = new THREE.Mesh(new THREE.BoxGeometry(22, 0.5, 7.6), deckAsphalt);
    causeway.position.set(-208, 0.35, 14);
    causeway.castShadow = true;
    causeway.receiveShadow = true;
    this.group.add(causeway);
    physics.addStaticBox(-208, 0.35, 14, 22, 0.5, 7.6);

    // Causeway side railings & end barrier
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(22, 0.85, 0.35), wallMat);
      rail.position.set(-208, 0.95, 14 + side * 3.65);
      rail.castShadow = true;
      this.group.add(rail);
      physics.addStaticBox(-208, 0.95, 14 + side * 3.65, 22, 0.85, 0.35);
    }
    const endRail = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.85, 7.6), wallMat);
    endRail.position.set(-218.8, 0.95, 14);
    endRail.castShadow = true;
    this.group.add(endRail);
    physics.addStaticBox(-218.8, 0.95, 14, 0.4, 0.85, 7.6);

    // Coastal concrete tetrapods along the water's edge
    const tetraGeo = new THREE.OctahedronGeometry(0.85, 0);
    for (let z = -205; z <= 205; z += 6.5) {
      if (z > 6 && z < 22) continue;
      const pod = new THREE.Mesh(tetraGeo, wallMat);
      pod.position.set(-200.5 + Math.sin(z) * 0.4, 0.45, z);
      pod.rotation.set(z * 0.3, z * 0.7, 0);
      this.group.add(pod);
    }

    // Waterfront Palm Trees & Street Lamps along the promenade (x = -194)
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4c35, roughness: 0.9 });
    const palmLeafMat = new THREE.MeshStandardMaterial({ color: 0x2d6a3e, roughness: 0.78 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.35 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xfff0b3 });

    for (let z = -180; z <= 180; z += 30) {
      if (z > -4 && z < 32) continue;
      // Palm tree
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 5.2, 8), trunkMat);
      trunk.position.set(-194, 2.6, z);
      trunk.castShadow = true;
      this.group.add(trunk);
      physics.addStaticBox(-194, 2.6, z, 0.55, 5.2, 0.55);

      for (let f = 0; f < 5; f++) {
        const ang = (f * Math.PI * 2) / 5;
        const frond = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 2.4), palmLeafMat);
        frond.position.set(-194 + Math.sin(ang) * 1.1, 5.25, z + Math.cos(ang) * 1.1);
        frond.rotation.y = ang;
        frond.rotation.x = 0.28;
        frond.castShadow = true;
        this.group.add(frond);
      }

      // Waterfront street lamp offset by +14m
      const lz = z + 14;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, 5.4, 8), poleMat);
      pole.position.set(-194.2, 2.7, lz);
      pole.castShadow = true;
      this.group.add(pole);
      physics.addStaticBox(-194.2, 2.7, lz, 0.32, 5.4, 0.32);

      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.12, 0.14), poleMat);
      arm.position.set(-193.55, 5.35, lz);
      this.group.add(arm);

      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.12, 0.26), bulbMat);
      bulb.position.set(-193.0, 5.25, lz);
      this.group.add(bulb);
    }
  }

  // ---------------------------------------------------------------------------
  // 8. 2 km Airport Runway / Top-Speed Test Track (x = 135, z = 0..2000)
  // ---------------------------------------------------------------------------
  private buildAirportSpeedTrack(physics: PhysicsWorld): void {
    const rx = 135;
    const rw = 22;
    const len = 2020;
    const track = new THREE.Group();

    const tarmacMat = surfaceMaterial(makeAsphaltMaps(), { repeatX: 1, repeatY: 125 });
    const connMat = surfaceMaterial(makeAsphaltMaps(), { repeatX: 1, repeatY: 3 });

    const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, roughness: 0.92 });
    const whiteMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });

    // Connector road from East Perimeter Road (x = 82, z = 14) onto the Runway
    const conn = new THREE.Mesh(new THREE.PlaneGeometry(42, 14), connMat);
    conn.rotation.x = -Math.PI / 2;
    conn.position.set(105, 0.042, 14);
    conn.receiveShadow = true;
    track.add(conn);

    // Main 2 km Runway surface + shoulders
    const shoulder = new THREE.Mesh(new THREE.PlaneGeometry(rw + 10, len + 20), shoulderMat);
    shoulder.rotation.x = -Math.PI / 2;
    shoulder.position.set(rx, 0.036, 1000);
    shoulder.receiveShadow = true;
    track.add(shoulder);

    const runway = new THREE.Mesh(new THREE.PlaneGeometry(rw, len), tarmacMat);
    runway.rotation.x = -Math.PI / 2;
    runway.position.set(rx, 0.048, 1000);
    runway.receiveShadow = true;
    track.add(runway);

    // Edge lines
    for (const side of [-1, 1]) {
      const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.45, len - 10), whiteMat);
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(rx + side * (rw / 2 - 0.8), 0.056, 1000);
      track.add(edge);
    }

    // Piano-key threshold markings at start (z = 12) and end (z = 1988)
    for (const tz of [12, 1988]) {
      for (let kx = -8; kx <= 8; kx += 2.2) {
        const key = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 12), whiteMat);
        key.rotation.x = -Math.PI / 2;
        key.position.set(rx + kx, 0.058, tz);
        track.add(key);
      }
    }

    // Dashed centerline (instanced for 60/120 FPS performance)
    const dashCount = 62;
    const dashMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.45, 16), whiteMat, dashCount);
    const dDummy = new THREE.Object3D();
    for (let i = 0; i < dashCount; i++) {
      dDummy.position.set(rx, 0.056, 36 + i * 31.5);
      dDummy.rotation.set(-Math.PI / 2, 0, 0);
      dDummy.updateMatrix();
      dashMesh.setMatrixAt(i, dDummy.matrix);
    }
    track.add(dashMesh);

    // Runway edge lights (instanced) + glowing night-mode emissives
    const amberGlowMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xfacc15,
      emissiveIntensity: 0.45,
      roughness: 0.3,
    });
    const greenGlowMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 0.45,
      roughness: 0.3,
    });
    const redGlowMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xef4444,
      emissiveIntensity: 0.45,
      roughness: 0.3,
    });
    const blueGlowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.45,
      roughness: 0.3,
    });
    this.airportGlowMats.push(amberGlowMat, greenGlowMat, redGlowMat, blueGlowMat);

    const lightCount = 80;
    const lightGeo = new THREE.BoxGeometry(0.36, 0.24, 0.36);
    const edgeLights = new THREE.InstancedMesh(lightGeo, amberGlowMat, lightCount * 2);
    let li = 0;
    for (let i = 0; i < lightCount; i++) {
      const lz = 20 + i * 25;
      for (const side of [-1, 1]) {
        dDummy.position.set(rx + side * (rw / 2 + 0.6), 0.12, lz);
        dDummy.rotation.set(0, 0, 0);
        dDummy.updateMatrix();
        edgeLights.setMatrixAt(li++, dDummy.matrix);
      }
    }
    track.add(edgeLights);

    // Green threshold approach lights at runway start (z = 2)
    for (let kx = -9; kx <= 9; kx += 3) {
      const gl = new THREE.Mesh(lightGeo, greenGlowMat);
      gl.position.set(rx + kx, 0.14, 2);
      track.add(gl);
    }

    // Blue taxiway edge lights along x = 152 (apron edge)
    const taxiLights = new THREE.InstancedMesh(lightGeo, blueGlowMat, 18);
    for (let i = 0; i < 18; i++) {
      dDummy.position.set(152.2, 0.12, 24 + i * 12);
      dDummy.rotation.set(0, 0, 0);
      dDummy.updateMatrix();
      taxiLights.setMatrixAt(i, dDummy.matrix);
    }
    track.add(taxiLights);

    // Red end-of-runway warning lights at z = 2005
    for (let kx = -9; kx <= 9; kx += 3) {
      const rl = new THREE.Mesh(lightGeo, redGlowMat);
      rl.position.set(rx + kx, 0.14, 2005);
      track.add(rl);
    }

    // Distance marker boards (250m, 500m, 1000m, 1500m, 2000m)
    const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 });
    for (const dist of [250, 500, 1000, 1500, 2000]) {
      const dz = dist;
      const sx = rx - rw / 2 - 2.6;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.8, 8), postMat);
      post.position.set(sx, 1.4, dz);
      track.add(post);

      const tex = makeCanvasTexture(256, 128, (ctx, w, h) => {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 6;
        ctx.strokeRect(4, 4, w - 8, h - 8);
        ctx.fillStyle = '#facc15';
        ctx.font = 'bold 54px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${dist}m`, w / 2, h / 2);
      });
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 1.2, 0.12),
        new THREE.MeshBasicMaterial({ map: tex }),
      );
      board.position.set(sx, 2.7, dz);
      board.rotation.y = Math.PI;
      track.add(board);
    }

    // Low 0.45m runway side curbs placed 5.5m outside runway edges (x = 118.5 & 151.5)
    // so airplane wingtips never clip during takeoff/landing, plus clean North/South end stops.
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.88 });
    const sideCurbs: Array<[number, number, number, number]> = [
      // West side curb (x = 118.5) split around z = 2..26 connector & z = 171..189 South Outer Ring crossing
      [rx - rw / 2 - 5.5, -2, 1.2, 8],
      [rx - rw / 2 - 5.5, 98.5, 1.2, 145],
      [rx - rw / 2 - 5.5, 1103.5, 1.2, 1829],
      // East side curb (x = 151.5) starts south of the expanded airport apron/heliport (z >= 256)
      [rx + rw / 2 + 5.5, -2, 1.2, 8],
      [rx + rw / 2 + 5.5, 1138, 1.2, 1760],
    ];
    for (const [wx, wz, ww, wd] of sideCurbs) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(ww, 0.45, wd), wallMat);
      curb.position.set(wx, 0.225, wz);
      curb.receiveShadow = true;
      track.add(curb);
      physics.addStaticBox(wx, 0.225, wz, ww, 0.45, wd);
    }

    // North start wall & South 2km end wall
    const endStops: Array<[number, number, number, number]> = [
      [rx, -6, rw + 11, 1.5],
      [rx, 2018, rw + 11, 1.8],
    ];
    for (const [wx, wz, ww, wd] of endStops) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(ww, 2.2, wd), wallMat);
      wall.position.set(wx, 1.1, wz);
      wall.receiveShadow = true;
      track.add(wall);
      physics.addStaticBox(wx, 1.1, wz, ww, 2.2, wd);
    }

    this.group.add(track);
  }

  // ---------------------------------------------------------------------------
  // 9. Airport Terminal, ATC Tower & Aircraft Hangar (x = 152..184, z = 24..152)
  // ---------------------------------------------------------------------------
  private buildAirportComplex(physics: PhysicsWorld): void {
    const complex = new THREE.Group();

    const apronMat = surfaceMaterial(makeAsphaltMaps(), { repeatX: 2, repeatY: 8 });
    const concreteMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.85 }), 'stone');
    const darkSteelMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.35 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0ea5e9,
      roughness: 0.12,
      metalness: 0.5,
      clearcoat: 0.9,
      transparent: true,
      opacity: 0.78,
    });
    const hangarMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.5, roughness: 0.48 });

    // Expanded Airport Parking Apron (x = 152..186, z = 18..248) & Taxiway connecting to x = 135 Runway
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(34, 230), apronMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(169, 0.04, 133);
    apron.receiveShadow = true;
    complex.add(apron);

    // Unified Airport Heritage Puddled Cobblestone Motor Plaza (x = 202..354, z = -20..180)
    // Split sand in IndiaWorld ensures zero overlap and razor-sharp puddle reflections.
    const cobbleMat = surfaceMaterial(makeCobblestoneMaps(), {
      repeatX: 22,
      repeatY: 28,
      roughness: 0.65,
      normalScale: 1.0,
      envMapIntensity: 1.3,
      wet: 'stone',
    });
    cobbleMat.onBeforeCompile = (shader) => {
      shader.uniforms.uPuddleTime = this.puddleUniforms.uPuddleTime;
      shader.uniforms.uRippleOrigin = this.puddleUniforms.uRippleOrigin;
      shader.uniforms.uRippleSpeed = this.puddleUniforms.uRippleSpeed;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vPuddleWorldPos;',
        )
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvPuddleWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uPuddleTime;\nuniform vec3 uRippleOrigin;\nuniform float uRippleSpeed;\nvarying vec3 vPuddleWorldPos;',
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            // Strict water-only mask: near-mirror puddle pixels in orm.webp only,
            // and never on the z = 14 asphalt road corridor.
            float offRoad = smoothstep(7.2, 8.8, abs(vPuddleWorldPos.z - 14.0));
            float puddleMask = smoothstep(0.11, 0.03, roughnessFactor) * offRoad;
            vec2 camDistXZ = vPuddleWorldPos.xz - cameraPosition.xz;
            if (dot(camDistXZ, camDistXZ) < 1225.0 && puddleMask > 0.02) {
              vec2 wp = vPuddleWorldPos.xz;
              // Fast 2-wave capillary ripple across standing water
              float p1 = dot(wp, vec2(4.2, 2.9)) - uPuddleTime * 1.85;
              float p2 = dot(wp, vec2(-3.1, 4.7)) + uPuddleTime * 1.45;
              float wx = cos(p1) * 0.022 + cos(p2) * 0.018;
              float wz = sin(p1) * 0.022 - sin(p2) * 0.018;
              // Speed-coupled tire wake displacement (bounded to 10m around wheel)
              if (uRippleSpeed > 0.02) {
                vec2 d = wp - uRippleOrigin.xz;
                if (abs(d.x) < 10.0 && abs(d.y) < 10.0) {
                  float dist = length(d) + 0.001;
                  float wakeEnv = exp(-dist * 0.28) * smoothstep(10.0, 0.4, dist) * uRippleSpeed;
                  float wake = cos(dist * 13.0 - uPuddleTime * 10.5) * wakeEnv;
                  vec2 dir = d / dist;
                  wx += dir.x * wake * 0.11;
                  wz += dir.y * wake * 0.11;
                }
              }
              normal = normalize(normal + vec3(wx, 0.0, wz) * puddleMask);
            }
          }`,
        );
    };
    const cobblePlaza = new THREE.Mesh(new THREE.PlaneGeometry(152, 200), cobbleMat);
    cobblePlaza.rotation.x = -Math.PI / 2;
    cobblePlaza.position.set(278, 0.036, 80);
    cobblePlaza.receiveShadow = true;
    complex.add(cobblePlaza);

    // Single-row clean parking stripes along z = 48 (clear of z = 14 raised road embankment)
    const plazaLineMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    for (const lx of [208.5, 215.5, 222.5, 229.5, 236.5, 243.5, 250.5, 259, 267, 275, 283, 291, 299.5, 310, 320, 330, 341]) {
      const divider = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 12.5), plazaLineMat);
      divider.rotation.x = -Math.PI / 2;
      divider.position.set(lx, 0.052, 48);
      complex.add(divider);
    }

    const taxiway = new THREE.Mesh(new THREE.PlaneGeometry(18, 224), apronMat);
    taxiway.rotation.x = -Math.PI / 2;
    taxiway.position.set(146, 0.042, 130);
    taxiway.receiveShadow = true;
    complex.add(taxiway);

    // 5 Spacious Aircraft Parking Bays (z = 34, 64, 96, 130, 160) — completely open front to runway
    const bayLineMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });

    const bayBoundaryGeo = new THREE.PlaneGeometry(26, 0.32);
    const bayBackGeo = new THREE.PlaneGeometry(0.32, 26);
    const bayLeadInGeo = new THREE.PlaneGeometry(19, 0.38);
    const bayStopGeo = new THREE.PlaneGeometry(0.38, 4.2);
    for (const bz of [34, 64, 96, 130, 160]) {
      for (const dz of [-13, 13]) {
        const sideLine = new THREE.Mesh(bayBoundaryGeo, bayLineMat);
        sideLine.rotation.x = -Math.PI / 2;
        sideLine.position.set(169.5, 0.048, bz + dz);
        complex.add(sideLine);
      }
      const backLine = new THREE.Mesh(bayBackGeo, bayLineMat);
      backLine.rotation.x = -Math.PI / 2;
      backLine.position.set(182.5, 0.048, bz);
      complex.add(backLine);

      const leadIn = new THREE.Mesh(bayLeadInGeo, bayLineMat);
      leadIn.rotation.x = -Math.PI / 2;
      leadIn.position.set(164, 0.048, bz);
      complex.add(leadIn);

      const stopBar = new THREE.Mesh(bayStopGeo, bayLineMat);
      stopBar.rotation.x = -Math.PI / 2;
      stopBar.position.set(174, 0.048, bz);
      complex.add(stopBar);
    }

    // 1. Airport Terminal Building shifted East to (196, z = 64) clear of wide wings
    const tx = 196;
    const tz = 64;
    const termGroup = new THREE.Group();
    complex.add(termGroup);
    const termBody = new THREE.Mesh(new THREE.BoxGeometry(11, 8.5, 32), concreteMat);
    termBody.position.set(tx, 4.25, tz);
    termBody.castShadow = true;
    termBody.receiveShadow = true;
    termGroup.add(termBody);
    const termCollider = physics.addStaticBox(tx, 4.25, tz, 11, 8.5, 32);

    const termGlass = new THREE.Mesh(new THREE.BoxGeometry(11.3, 5.2, 28), glassMat);
    termGlass.position.set(tx, 4.6, tz);
    termGroup.add(termGlass);

    const termRoof = new THREE.Mesh(new THREE.BoxGeometry(14.5, 0.7, 35), darkSteelMat);
    termRoof.position.set(tx - 0.8, 8.85, tz);
    termRoof.castShadow = true;
    termGroup.add(termRoof);

    const signTex = makeCanvasTexture(512, 96, (ctx, w, h) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 28px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('AIRPORT 2KM & TEJAS JET', w / 2, h * 0.36);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 19px sans-serif';
      ctx.fillText('INDIRA GANDHI INTL TERMINAL', w / 2, h * 0.74);
    });
    const signBoard = new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 1.5, 14),
      new THREE.MeshBasicMaterial({ map: signTex }),
    );
    signBoard.position.set(tx - 5.65, 7.6, tz);
    termGroup.add(signBoard);
    this.destructibles.push({
      id: 'airport-terminal',
      name: 'Airport Terminal',
      mesh: termGroup,
      bodies: [termCollider],
      cx: tx,
      cz: tz,
      radius: 17,
      color: 0xd1d5db,
      destroyed: false,
    });

    // 2. Air Traffic Control (ATC) Tower shifted East to (196, z = 28)
    const ax = 196;
    const az = 28;
    const atcGroup = new THREE.Group();
    complex.add(atcGroup);
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(3.6, 22, 3.6), concreteMat);
    shaft.position.set(ax, 11, az);
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    atcGroup.add(shaft);
    const atcCollider = physics.addStaticBox(ax, 11, az, 3.6, 22, 3.6);

    const cabBase = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.8, 6.8), darkSteelMat);
    cabBase.position.set(ax, 22.4, az);
    cabBase.castShadow = true;
    atcGroup.add(cabBase);

    const cabGlass = new THREE.Mesh(new THREE.BoxGeometry(6.2, 3.2, 6.2), glassMat);
    cabGlass.position.set(ax, 24.4, az);
    atcGroup.add(cabGlass);

    const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.6, 7.2), darkSteelMat);
    cabRoof.position.set(ax, 26.3, az);
    cabRoof.castShadow = true;
    atcGroup.add(cabRoof);

    const radarMast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 4.2, 8), darkSteelMat);
    radarMast.position.set(ax, 28.7, az);
    atcGroup.add(radarMast);
    this.destructibles.push({
      id: 'airport-atc',
      name: 'ATC Control Tower',
      mesh: atcGroup,
      bodies: [atcCollider],
      cx: ax,
      cz: az,
      radius: 5.5,
      color: 0x0ea5e9,
      destroyed: false,
    });

    // 3. Aircraft Hangar shifted East to (196, z = 128) — open bay facing -X toward the runway
    const hx = 196;
    const hz = 128;
    const hangarGroup = new THREE.Group();
    complex.add(hangarGroup);
    const hangarBodies: RAPIER.RigidBody[] = [];
    const hangarBack = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8.2, 22), hangarMat);
    hangarBack.position.set(hx + 5.6, 4.1, hz);
    hangarBack.castShadow = true;
    hangarBack.receiveShadow = true;
    hangarGroup.add(hangarBack);
    hangarBodies.push(physics.addStaticBox(hx + 5.6, 4.1, hz, 0.8, 8.2, 22));

    for (const side of [-1, 1]) {
      const sideWall = new THREE.Mesh(new THREE.BoxGeometry(12, 8.2, 0.8), hangarMat);
      sideWall.position.set(hx, 4.1, hz + side * 10.6);
      sideWall.castShadow = true;
      sideWall.receiveShadow = true;
      hangarGroup.add(sideWall);
      hangarBodies.push(physics.addStaticBox(hx, 4.1, hz + side * 10.6, 12, 8.2, 0.8));
    }

    const hangarRoof = new THREE.Mesh(new THREE.BoxGeometry(12.8, 0.7, 22.8), darkSteelMat);
    hangarRoof.position.set(hx, 8.55, hz);
    hangarRoof.castShadow = true;
    hangarRoof.receiveShadow = true;
    hangarGroup.add(hangarRoof);
    hangarBodies.push(physics.addStaticBox(hx, 8.55, hz, 12.8, 0.7, 22.8));
    this.destructibles.push({
      id: 'airport-hangar',
      name: 'Aircraft Hangar',
      mesh: hangarGroup,
      bodies: hangarBodies,
      cx: hx,
      cz: hz,
      radius: 13,
      color: 0x64748b,
      destroyed: false,
    });

    // 4. Unified 3-Pad Airport Heliport (x = 168, z = 192, 212, 232)
    const hMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const hBarGeo = new THREE.PlaneGeometry(0.65, 4.2);
    const hPadGeo = new THREE.CylinderGeometry(7.6, 7.8, 0.12, 24);
    const hRingGeo = new THREE.RingGeometry(5.6, 6.1, 24);
    const hPadMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.9 });
    const hRingMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide });
    const hBeaconMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });

    for (const hzPos of [192, 212, 232]) {
      const hPadGroup = new THREE.Group();
      hPadGroup.position.set(168, 0.06, hzPos);

      const hPad = new THREE.Mesh(hPadGeo, hPadMat);
      hPad.receiveShadow = true;
      hPadGroup.add(hPad);

      const hRing = new THREE.Mesh(hRingGeo, hRingMat);
      hRing.rotation.x = -Math.PI / 2;
      hRing.position.y = 0.065;
      hPadGroup.add(hRing);

      for (const sx of [-1.25, 1.25]) {
        const bar = new THREE.Mesh(hBarGeo, hMat);
        bar.rotation.x = -Math.PI / 2;
        bar.position.set(sx, 0.068, 0);
        hPadGroup.add(bar);
      }
      const hCross = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.65), hMat);
      hCross.rotation.x = -Math.PI / 2;
      hCross.position.y = 0.068;
      hPadGroup.add(hCross);

      for (const [bx, bz] of [[-5.8, -5.8], [5.8, -5.8], [-5.8, 5.8], [5.8, 5.8]]) {
        const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.4), hBeaconMat);
        beacon.position.set(bx, 0.14, bz);
        hPadGroup.add(beacon);
      }
      complex.add(hPadGroup);
    }

    this.group.add(complex);
  }

  // ---------------------------------------------------------------------------
  // 10. NHAI FASTag Toll Plaza (x = -90, z = -180 on North Outer Expressway)
  // ---------------------------------------------------------------------------
  private static tollPlazaPromise: Promise<THREE.Group | null> | null = null;

  private static loadTollPlazaGlb(): Promise<THREE.Group | null> {
    if (!CityLandmarks.tollPlazaPromise) {
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      CityLandmarks.tollPlazaPromise = loadGltfWithCache(
        loader,
        `${import.meta.env.BASE_URL}models/toll_plaza.glb`,
      )
        .then((gltf) => {
          const root = gltf.scene;
          root.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            m.castShadow = false;
            m.receiveShadow = true;
            const mat = m.material as THREE.MeshStandardMaterial & { transmission?: number };
            if (mat) {
              if (typeof mat.transmission === 'number' && mat.transmission > 0) {
                mat.transmission = 0;
                mat.transparent = true;
                mat.opacity = 0.45;
              }
              if (typeof mat.roughness === 'number') mat.roughness = Math.max(0.12, mat.roughness);
            }
          });
          return root;
        })
        .catch(() => null);
    }
    return CityLandmarks.tollPlazaPromise;
  }

  private buildTollPlaza(physics: PhysicsWorld, tollX: number, tollZ: number, id: string): void {
    const plaza = new THREE.Group();
    this.group.add(plaza);
    const plazaRecord = {
      x: tollX,
      z: tollZ,
      lanes: [] as Array<{ z: number; pivot: THREE.Group; angle: number; body: RAPIER.RigidBody; wait: number }>,
      beacons: [] as THREE.Mesh[],
    };
    this.tollPlazas.push(plazaRecord);
    this.tollPositions.push({ x: tollX, z: tollZ });

    const concreteMat = wetTag(new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.85 }), 'stone');
    const nhaiBlueMat = new THREE.MeshStandardMaterial({ color: 0x0f3b82, roughness: 0.42, metalness: 0.15 });
    const nhaiOrangeMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.45 });
    const boothGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      roughness: 0.15,
      metalness: 0.3,
      transparent: true,
      opacity: 0.72,
    });
    const boomRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const boomWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
    const roadMat = surfaceMaterial(makeAsphaltMaps(), {
      repeatX: 4,
      repeatY: 4,
      roughness: 0.88,
      envMapIntensity: 0.55,
      normalScale: 0.9,
      wet: 'road',
    });
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });

    // Wider 4-lane asphalt plaza deck (36m wide along Z, 42m long along X)
    // with smooth tapered flare wedges merging back into the 16m 2-lane road.
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(42, 36), roadMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(tollX, 0.046, tollZ);
    apron.receiveShadow = true;
    plaza.add(apron);

    for (const side of [-1, 1]) {
      const flareGeo = new THREE.BufferGeometry();
      const xInner = tollX + side * 21;
      const xOuter = tollX + side * 48;
      const wIn = 18; // half of 36m (4 wide lanes)
      const wOut = 8; // half of 16m (2 lanes)
      const verts = new Float32Array([
        xInner, 0.041, tollZ - wIn,
        xOuter, 0.041, tollZ - wOut,
        xOuter, 0.041, tollZ + wOut,
        xInner, 0.041, tollZ - wIn,
        xOuter, 0.041, tollZ + wOut,
        xInner, 0.041, tollZ + wIn,
      ]);
      flareGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      flareGeo.setAttribute(
        'uv',
        new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0.2, 2, 0.8, 0, 0, 2, 0.8, 0, 1]), 2),
      );
      flareGeo.computeVertexNormals();
      const flare = new THREE.Mesh(flareGeo, roadMat);
      flare.receiveShadow = true;
      plaza.add(flare);
    }

    // Crisp 4-lane markings & stop bars across the toll plaza
    for (const laneCenterZ of [-10.1, -3.38, 3.38, 10.1]) {
      for (const side of [-1, 1]) {
        const stopBar = new THREE.Mesh(new THREE.PlaneGeometry(0.45, 4.6), lineMat);
        stopBar.rotation.x = -Math.PI / 2;
        stopBar.position.set(tollX + side * 5.2, 0.048, tollZ + laneCenterZ);
        plaza.add(stopBar);
      }
    }

    // Toll islands & booths collider structure (procedural visuals swap to toll_plaza.glb on load)
    const tollStruct = new THREE.Group();
    plaza.add(tollStruct);
    const fallbackGroup = new THREE.Group();
    tollStruct.add(fallbackGroup);
    const tollBodies: RAPIER.RigidBody[] = [];
    const islandZs = [-13.5, -6.75, 0, 6.75, 13.5].map((o) => tollZ + o);
    for (const [idx, iz] of islandZs.entries()) {
      const island = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.36, 0.82), concreteMat);
      island.position.set(tollX, 0.18, iz);
      island.castShadow = true;
      island.receiveShadow = true;
      fallbackGroup.add(island);
      tollBodies.push(physics.addStaticBox(tollX, 0.18, iz, 7.6, 0.36, 0.82));

      // Canopy support pillar on every island
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.45, 5.2, 0.45), nhaiBlueMat);
      col.position.set(tollX - 2.6, 2.75, iz);
      col.castShadow = true;
      fallbackGroup.add(col);
      tollBodies.push(physics.addStaticBox(tollX - 2.6, 2.75, iz, 0.45, 5.2, 0.45));

      const col2 = new THREE.Mesh(new THREE.BoxGeometry(0.45, 5.2, 0.45), nhaiBlueMat);
      col2.position.set(tollX + 2.6, 2.75, iz);
      col2.castShadow = true;
      fallbackGroup.add(col2);
      tollBodies.push(physics.addStaticBox(tollX + 2.6, 2.75, iz, 0.45, 5.2, 0.45));

      // Toll Booth cabin on the 3 inner islands
      if (idx > 0 && idx < islandZs.length - 1) {
        const booth = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.5, 0.78), concreteMat);
        booth.position.set(tollX, 1.55, iz);
        booth.castShadow = true;
        fallbackGroup.add(booth);
        tollBodies.push(physics.addStaticBox(tollX, 1.55, iz, 2.8, 2.5, 0.78));

        const win = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.1, 0.82), boothGlassMat);
        win.position.set(tollX, 1.85, iz);
        fallbackGroup.add(win);

        const trim = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.28, 0.84), nhaiOrangeMat);
        trim.position.set(tollX, 2.85, iz);
        fallbackGroup.add(trim);
      }
    }
    this.destructibles.push({
      id,
      name: id === 'toll-plaza' ? 'NHAI Toll Plaza' : id === 'toll-plaza-south' ? 'South Ring Toll Plaza' : 'Heritage Ring Toll Plaza',
      mesh: tollStruct,
      bodies: tollBodies,
      cx: tollX,
      cz: tollZ,
      radius: 13,
      color: 0x0f3b82,
      destroyed: false,
    });

    // Overhead NHAI FASTag Canopy (in fallbackGroup so toll_plaza.glb cleanly replaces it)
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.75, 22.8), nhaiBlueMat);
    canopy.position.set(tollX, 5.6, tollZ);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    fallbackGroup.add(canopy);

    const canopyStripe = new THREE.Mesh(new THREE.BoxGeometry(9.75, 0.22, 22.9), nhaiOrangeMat);
    canopyStripe.position.set(tollX, 5.28, tollZ);
    fallbackGroup.add(canopyStripe);

    void CityLandmarks.loadTollPlazaGlb().then((model) => {
      if (!model) return;
      const glbToll = model.clone(true);
      // Uniform 1.25 scale matches the 4-lane layout cleanly so buses/SUVs/F1 pass easily
      glbToll.position.set(tollX, 0.07, tollZ);
      glbToll.rotation.y = Math.PI / 2;
      glbToll.scale.set(1.25, 1.25, 1.25);
      fallbackGroup.visible = false;
      tollStruct.add(glbToll);
      glbToll.updateMatrixWorld(true);

      // Replace procedural fallback boxes with an exact triangle-accurate trimesh
      // collider built from ALL booths, concrete dividers, and pillars (skipping
      // only flat road decks and overhead canopy roofs).
      for (const b of tollBodies) b.setEnabled(false);
      const verts: number[] = [];
      const indices: number[] = [];
      const vTmp = new THREE.Vector3();
      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const triN = new THREE.Vector3();
      glbToll.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.geometry) return;
        const bb = new THREE.Box3().setFromObject(m);
        const w = bb.max.x - bb.min.x;
        const h = bb.max.y - bb.min.y;
        const d = bb.max.z - bb.min.z;
        if (h < 0.45) return; // flat road deck / markings
        if (bb.min.y > 2.6) return; // overhead canopy / signage above vehicles
        const pos = m.geometry.getAttribute('position');
        if (!pos) return;
        const isLargeMesh = w > 45 || d > 45;
        const base = verts.length / 3;
        for (let i = 0; i < pos.count; i++) {
          vTmp.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          verts.push(vTmp.x, vTmp.y, vTmp.z);
        }
        const flipWinding = m.matrixWorld.determinant() < 0;
        const idx = m.geometry.getIndex();
        const pushTri = (ia: number, ib: number, ic: number) => {
          if (isLargeMesh) {
            // Skip flat ground triangles on oversized combined meshes while keeping
            // every vertical concrete divider, island, and booth wall!
            vA.set(verts[ia * 3], verts[ia * 3 + 1], verts[ia * 3 + 2]);
            vB.set(verts[ib * 3], verts[ib * 3 + 1], verts[ib * 3 + 2]);
            vC.set(verts[ic * 3], verts[ic * 3 + 1], verts[ic * 3 + 2]);
            e1.subVectors(vB, vA);
            e2.subVectors(vC, vA);
            triN.crossVectors(e1, e2).normalize();
            if (Math.abs(triN.y) > 0.9 && Math.max(vA.y, vB.y, vC.y) < 0.25) return;
          }
          if (flipWinding) indices.push(ia, ic, ib);
          else indices.push(ia, ib, ic);
        };
        if (idx) {
          for (let i = 0; i + 2 < idx.count; i += 3) {
            pushTri(base + idx.getX(i), base + idx.getX(i + 1), base + idx.getX(i + 2));
          }
        } else {
          for (let i = 0; i + 2 < pos.count; i += 3) {
            pushTri(base + i, base + i + 1, base + i + 2);
          }
        }
      });
      if (indices.length > 0) {
        const rb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        physics.world.createCollider(
          RAPIER.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(indices)).setCollisionGroups(
            STATIC_GROUPS,
          ),
          rb,
        );
        tollBodies.push(rb);
      }

      // perf: freeze after the async load (startup freeze already ran)
      glbToll.traverse((o) => {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      });
    });

    const signTex = makeCanvasTexture(1024, 160, (ctx, w, h) => {
      ctx.fillStyle = '#0f3b82';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f97316';
      ctx.fillRect(0, 0, w, 14);
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 62px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NHAI TOLL PLAZA • FASTAG', w / 2, h / 2);
    });
    const signMat = new THREE.MeshBasicMaterial({ map: signTex });
    for (const side of [-1, 1]) {
      const board = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.5, 19.5), signMat);
      board.position.set(tollX + side * 4.85, 5.85, tollZ);
      fallbackGroup.add(board);
    }

    // Amber warning beacons on top of canopy
    for (const bzOff of [-9, -3, 3, 9]) {
      const bz = tollZ + bzOff;
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.26, 0.45, 10),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b }),
      );
      beacon.position.set(tollX, 6.2, bz);
      plaza.add(beacon);
      plazaRecord.beacons.push(beacon);
    }

    // 4 Animated Boom Barriers aligned to 1.25x lanes; solid down to y = 0 so low F1 noses cannot slip under
    const laneZs = [-12.6, -4.22, 4.22, 12.6].map((o) => tollZ + o);
    for (const lz of laneZs) {
      const pivotZ = lz - 3.2;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.15, 0.32), nhaiOrangeMat);
      post.position.set(tollX + 2.1, 0.72, pivotZ);
      plaza.add(post);

      const pivot = new THREE.Group();
      pivot.position.set(tollX + 2.1, 1.12, pivotZ);
      plaza.add(pivot);

      const armLen = 6.4;
      const segs = 6;
      const segLen = armLen / segs;
      for (let s = 0; s < segs; s++) {
        const seg = new THREE.Mesh(
          new THREE.BoxGeometry(0.08, 0.1, segLen),
          s % 2 === 0 ? boomRedMat : boomWhiteMat,
        );
        seg.position.set(0, 0, segLen * (s + 0.5));
        pivot.add(seg);
      }

      const barrierBody = physics.addStaticBox(tollX + 2.1, 1.0, lz, 1.6, 2.2, 6.4);
      plazaRecord.lanes.push({ z: lz, pivot, angle: 0, body: barrierBody, wait: 0 });
    }
  }

  private updateTollPlaza(dt: number, focusPos?: THREE.Vector3, remotePositions?: THREE.Vector3[]): void {
    const triggerDistSq = 28 * 28;
    const openAngle = Math.PI * 0.46;
    const speed = 7.8;

    for (const plaza of this.tollPlazas) {
      // Gather bodies near THIS plaza once per frame.
      const nearby: Array<{ x: number; z: number }> = [];
      if (focusPos && Math.abs(focusPos.x - plaza.x) <= 28 && Math.abs(focusPos.z - plaza.z) <= 26) {
        nearby.push({ x: focusPos.x, z: focusPos.z });
      }
      if (remotePositions) {
        for (const rp of remotePositions) {
          if (Math.abs(rp.x - plaza.x) <= 28 && Math.abs(rp.z - plaza.z) <= 26) {
            nearby.push({ x: rp.x, z: rp.z });
          }
        }
      }
      this.physics.world.forEachRigidBody((body) => {
        if (!body.isDynamic() && !body.isKinematic()) return;
        const t = body.translation();
        if (t.y < -0.5 || t.y > 6.5) return;
        if (Math.abs(t.x - plaza.x) <= 28 && Math.abs(t.z - plaza.z) <= 26) {
          nearby.push({ x: t.x, z: t.z });
        }
      });

      // Only ONE lane serves an approacher: the lane nearest any of them.
      // Real Indian NHAI FASTag ETC auto-scans on approach (~1.1s) and raises
      // automatically, then auto-closes once the vehicle clears the lane.
      let openLane = -1;
      let bestDist = triggerDistSq;
      for (const p of nearby) {
        for (let li = 0; li < plaza.lanes.length; li++) {
          const dx = p.x - plaza.x;
          const dz = p.z - plaza.lanes[li].z;
          const d2 = dx * dx + dz * dz;
          if (d2 <= triggerDistSq && d2 < bestDist) {
            bestDist = d2;
            openLane = li;
          }
        }
      }

      for (let li = 0; li < plaza.lanes.length; li++) {
        const lane = plaza.lanes[li];
        lane.wait = li === openLane ? Math.min(3, lane.wait + dt) : 0;
        const target = li === openLane && lane.wait >= 1.1 ? openAngle : 0;
        const diff = target - lane.angle;
        const step = Math.sign(diff) * Math.min(Math.abs(diff), speed * dt);
        lane.angle += step;
        lane.pivot.rotation.x = -lane.angle;
        lane.body.setEnabled(lane.angle < 0.75);
      }

      // Pulse amber beacons
      const pulse = 0.5 + 0.5 * Math.sin(this.metroTime * 6.0);
      for (const b of plaza.beacons) {
        (b.material as THREE.MeshBasicMaterial).color.setRGB(1.0, 0.55 + pulse * 0.35, 0.05);
      }
    }
  }

  /** The lane nearest (atX, atZ) at the closest plaza — raised, or still waiting? */
  public isTollLaneOpen(atX: number, atZ: number): boolean {
    for (const plaza of this.tollPlazas) {
      if (Math.abs(atX - plaza.x) <= 28 && Math.abs(atZ - plaza.z) <= 26) {
        let li = 0;
        let best = Infinity;
        for (let i = 0; i < plaza.lanes.length; i++) {
          const d = Math.abs(atZ - plaza.lanes[i].z);
          if (d < best) { best = d; li = i; }
        }
        return plaza.lanes[li].angle > 0.75;
      }
    }
    return true; // not inside a plaza box — nothing is blocking
  }

  /** High-speed hit on a closed gate: the boom snaps open (barrier broken). */
  public smashTollBarrier(atX: number, atZ: number): void {
    for (const plaza of this.tollPlazas) {
      if (Math.abs(atX - plaza.x) <= 14 && Math.abs(atZ - plaza.z) <= 26) {
        let li = 0;
        let best = Infinity;
        for (let i = 0; i < plaza.lanes.length; i++) {
          const d = Math.abs(atZ - plaza.lanes[i].z);
          if (d < best) { best = d; li = i; }
        }
        const lane = plaza.lanes[li];
        lane.angle = Math.PI * 0.46;
        lane.wait = 12;
        lane.pivot.rotation.x = -lane.angle;
        lane.body.setEnabled(false);
        return;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 11. Working Indian Railway Fatak / Level Crossing (x = -128 across z = 14)
  // ---------------------------------------------------------------------------
  private buildRailwayFatak(physics: PhysicsWorld): void {
    const trackX = -128;
    const crossZ = 14;
    const trackLen = 340; // z = -156..184 (cleanly inside ±180 Outer Ring)
    const fatak = new THREE.Group();
    this.group.add(fatak);

    const railMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.85, roughness: 0.3 });
    const sleeperMat = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.92 });
    const ballastMat = new THREE.MeshStandardMaterial({ color: 0x57534e, roughness: 0.95 });

    // Ballast bed outside the z = 14 road (split so road stays clean at ROAD_Y)
    for (const [bz, blen] of [[-78, 170], [103, 162]] as Array<[number, number]>) {
      const bed = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.03, blen), ballastMat);
      bed.position.set(trackX, 0.015, bz);
      bed.receiveShadow = true;
      fatak.add(bed);
    }

    // Flush concrete sleepers (InstancedMesh, zero tall colliders)
    const sleeperGeo = new THREE.BoxGeometry(2.5, 0.036, 0.24);
    const sleeperZs: number[] = [];
    for (let z = -160; z <= 180; z += 1.1) {
      sleeperZs.push(z);
    }
    const sleepers = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperZs.length);
    const dummy = new THREE.Object3D();
    sleeperZs.forEach((sz, i) => {
      dummy.position.set(trackX, 0.028, sz);
      dummy.updateMatrix();
      sleepers.setMatrixAt(i, dummy.matrix);
    });
    sleepers.receiveShadow = true;
    fatak.add(sleepers);

    // Flush Indian Broad Gauge Steel Rails (1.68m gauge) at ROAD_Y — NO collider
    const railGeo = new THREE.BoxGeometry(0.11, 0.035, trackLen);
    for (const offset of [-0.84, 0.84]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(trackX + offset, 0.048, 12);
      fatak.add(rail);
    }

    // Fatak Gateman Cabin at (-134, z = 4)
    const cabinYellow = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.78 });
    const cabinRed = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.78 });
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(3.6, 3.0, 3.2), cabinYellow);
    cabin.position.set(trackX - 5.8, 1.5, crossZ - 9.8);
    cabin.castShadow = true;
    cabin.receiveShadow = true;
    fatak.add(cabin);
    physics.addStaticBox(trackX - 5.8, 1.5, crossZ - 9.8, 3.6, 3.0, 3.2);

    const cabinRoof = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.35, 3.8), cabinRed);
    cabinRoof.position.set(trackX - 5.8, 3.15, crossZ - 9.8);
    cabinRoof.castShadow = true;
    fatak.add(cabinRoof);

    // Railway Fatak warning signboard
    const fatakSignTex = makeCanvasTexture(512, 128, (ctx, w, h) => {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#b91c1c';
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, w - 10, h - 10);
      ctx.fillStyle = '#111827';
      ctx.font = 'bold 42px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('RAILWAY FATAK', w / 2, h * 0.38);
      ctx.fillStyle = '#b91c1c';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText('STOP WHEN BARRIER CLOSED', w / 2, h * 0.76);
    });
    const fatakSign = new THREE.Mesh(
      new THREE.BoxGeometry(3.6, 0.9, 0.14),
      new THREE.MeshBasicMaterial({ map: fatakSignTex }),
    );
    fatakSign.position.set(trackX - 5.8, 3.85, crossZ - 7.8);
    fatak.add(fatakSign);

    // 2 Red/White Striped Fatak Boom Barriers + Flashing Red Lights on both sides
    const postMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.55 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });

    for (const sideX of [-4.4, 4.4]) {
      const bx = trackX + sideX;
      const bz = crossZ - 7.4; // z = 6.6 (road edge)

      const post = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.4, 0.38), postMat);
      post.position.set(bx, 0.7, bz);
      post.castShadow = true;
      fatak.add(post);
      physics.addStaticBox(bx, 0.7, bz, 0.4, 1.4, 0.4);

      // Flashing red warning signal lamp on post
      const signalPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.8, 8), postMat);
      signalPole.position.set(bx, 1.4, bz);
      fatak.add(signalPole);

      const lightMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0x450a0a }),
      );
      lightMesh.position.set(bx, 2.9, bz);
      fatak.add(lightMesh);
      this.fatakLights.push(lightMesh);

      // Animated boom arm spanning the 14m road (z = 6.6 .. 21.2)
      const pivot = new THREE.Group();
      pivot.position.set(bx, 1.15, bz);
      fatak.add(pivot);

      const armLen = 14.4;
      const segs = 12;
      const segLen = armLen / segs;
      for (let s = 0; s < segs; s++) {
        const seg = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.12, segLen),
          s % 2 === 0 ? redMat : whiteMat,
        );
        seg.position.set(0, 0, segLen * (s + 0.5));
        pivot.add(seg);
      }
      this.fatakBarriers.push(pivot);

      // Kinematic collider spanning the 14.4m road when Fatak is closed (parked at y = -20 when open)
      const bBody = physics.addKinematicBox(bx, -20, crossZ, 0.45, 2.4, 14.4);
      this.fatakBarrierBodies.push({ body: bBody, x: bx, z: crossZ });
    }

    // Animated Indian Express Train (WAP-7 Locomotive + 3 LHB Coaches, total length ~54m)
    this.expressTrain = this.buildExpressTrain();
    this.expressTrain.position.set(trackX, 0.06, -155);
    this.group.add(this.expressTrain);
  }

  private buildExpressTrain(): THREE.Group {
    const train = new THREE.Group();
    const locoWhite = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.42 });
    const locoRed = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const lhbBlue = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.45 });
    const lhbRed = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.45 });
    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7, metalness: 0.4 });
    const winMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.6 });

    // 1. Indian Railways WAP-7 Locomotive (z = +20)
    const locoZ = 20;
    const locoBody = new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.2, 13.5), locoWhite);
    locoBody.position.set(0, 2.0, locoZ);
    locoBody.castShadow = true;
    train.add(locoBody);

    const locoStripe = new THREE.Mesh(new THREE.BoxGeometry(2.96, 0.65, 13.55), locoRed);
    locoStripe.position.set(0, 1.5, locoZ);
    train.add(locoStripe);

    const locoBogie = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.55, 12.6), darkMetal);
    locoBogie.position.set(0, 0.35, locoZ);
    train.add(locoBogie);

    const windshield = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.95, 13.62), winMat);
    windshield.position.set(0, 2.65, locoZ);
    train.add(windshield);

    const headlight = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.35, 13.68),
      new THREE.MeshBasicMaterial({ color: 0xfef08a }),
    );
    headlight.position.set(0, 1.8, locoZ);
    train.add(headlight);

    // 2. Three Express Coaches behind locomotive
    const coachZs = [5.5, -8.5, -22.5];
    for (const [idx, cz] of coachZs.entries()) {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2.85, 3.05, 12.8),
        idx % 2 === 0 ? lhbRed : lhbBlue,
      );
      body.position.set(0, 1.95, cz);
      body.castShadow = true;
      train.add(body);

      const windowBand = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.85, 11.4), winMat);
      windowBand.position.set(0, 2.25, cz);
      train.add(windowBand);

      const bogie = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.5, 11.8), darkMetal);
      bogie.position.set(0, 0.32, cz);
      train.add(bogie);
    }

    return train;
  }

  private updateRailwayFatak(dt: number): void {
    const syncedT = Date.now() / 1000;
    // 40-second symmetric loop: 0..20s Southbound (-155 -> +155), 20..40s Northbound (+155 -> -155)
    const loopT = syncedT % 40;
    const goingSouth = loopT < 20;
    const u = goingSouth ? loopT : loopT - 20;

    // 14s travel + 6s station dwell at each end
    const progress = Math.min(1, u / 14);
    const zPos = goingSouth ? -155 + progress * 310 : 155 - progress * 310;
    this.expressTrain.position.z = zPos;
    this.expressTrainSpeedZ = u < 14 ? (goingSouth ? 310 / 14 : -310 / 14) : 0;

    // Crossing is at z = 14. Close barriers ~4s before train arrives, open right after it clears.
    const shouldClose = goingSouth ? u >= 2.0 && u <= 9.6 : u >= 0.8 && u <= 8.4;
    const targetAngle = shouldClose ? 0 : Math.PI * 0.45;
    const diff = targetAngle - this.fatakBarrierAngle;
    this.fatakBarrierAngle += Math.sign(diff) * Math.min(Math.abs(diff), 2.4 * dt);

    for (const barrier of this.fatakBarriers) {
      barrier.rotation.x = -this.fatakBarrierAngle;
    }

    // Physically block road when barrier is lowered (< 0.28 rad), drop underground when open
    const barrierY = this.fatakBarrierAngle < 0.28 ? 1.2 : -20;
    for (const item of this.fatakBarrierBodies) {
      item.body.setNextKinematicTranslation({ x: item.x, y: barrierY, z: item.z });
    }

    // Alternate flashing red warning lights when closing or closed
    const flash = shouldClose ? Math.sin(syncedT * 10) > 0 : false;
    this.fatakLights.forEach((light, i) => {
      const on = shouldClose && (i % 2 === 0 ? flash : !flash);
      (light.material as THREE.MeshBasicMaterial).color.setHex(on ? 0xff1e1e : 0x3b0a0a);
    });
  }

  public isFatakClosed(): boolean {
    return this.fatakBarrierAngle < 0.28;
  }

  public getExpressTrainPose(): { x: number; z: number; halfW: number; halfL: number; speedZ: number } {
    return {
      x: -128,
      z: this.expressTrain.position.z,
      halfW: 1.75,
      halfL: 28,
      speedZ: this.expressTrainSpeedZ,
    };
  }

  // ---------------------------------------------------------------------------
  // 12. NHAI Green/Blue Directional Highway Gantries at Key Intersections
  // ---------------------------------------------------------------------------
  private buildNhaiGantries(physics: PhysicsWorld): void {
    const gantries = new THREE.Group();
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.72, roughness: 0.35 });

    const makeBoardTex = (
      header: string,
      headerBg: string,
      boardBg: string,
      lines: string[],
    ): THREE.CanvasTexture =>
      makeCanvasTexture(1024, 320, (ctx, w, h) => {
        ctx.fillStyle = boardBg;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = headerBg;
        ctx.fillRect(0, 0, w, 64);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 8;
        ctx.strokeRect(6, 6, w - 12, h - 12);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 34px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(header, w / 2, 34);

        ctx.font = 'bold 42px sans-serif';
        lines.forEach((line, idx) => {
          ctx.fillStyle = idx === 0 ? '#fde047' : '#ffffff';
          ctx.fillText(line, w / 2, 118 + idx * 68);
        });
      });

    let gantryIdx = 0;
    const addGantry = (
      gx: number,
      gz: number,
      spanAxis: 'x' | 'z',
      frontTex: THREE.CanvasTexture,
      backTex: THREE.CanvasTexture,
    ) => {
      const g = new THREE.Group();
      const gBodies: RAPIER.RigidBody[] = [];
      const halfSpan = 8.4; // Clear of 14m road width (±7m)
      const height = 6.2;

      for (const side of [-1, 1]) {
        const px = spanAxis === 'x' ? gx + side * halfSpan : gx;
        const pz = spanAxis === 'z' ? gz + side * halfSpan : gz;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, height + 0.6, 10), steelMat);
        pole.position.set(px, (height + 0.6) / 2, pz);
        pole.castShadow = true;
        g.add(pole);
        gBodies.push(physics.addStaticBox(px, (height + 0.6) / 2, pz, 0.5, height + 0.6, 0.5));
      }

      const beamLen = halfSpan * 2 + 0.8;
      const beam = new THREE.Mesh(
        new THREE.BoxGeometry(
          spanAxis === 'x' ? beamLen : 0.32,
          0.35,
          spanAxis === 'z' ? beamLen : 0.32,
        ),
        steelMat,
      );
      beam.position.set(gx, height + 0.1, gz);
      g.add(beam);

      const boardW = 12.6;
      const boardH = 3.2;
      const boardGeo = new THREE.PlaneGeometry(boardW, boardH);

      const frontFace = new THREE.Mesh(boardGeo, new THREE.MeshBasicMaterial({ map: frontTex }));
      const backFace = new THREE.Mesh(boardGeo, new THREE.MeshBasicMaterial({ map: backTex }));
      if (spanAxis === 'z') {
        frontFace.position.set(gx - 0.19, height + 0.15, gz);
        frontFace.rotation.y = -Math.PI / 2;
        backFace.position.set(gx + 0.19, height + 0.15, gz);
        backFace.rotation.y = Math.PI / 2;
      } else {
        frontFace.position.set(gx, height + 0.15, gz + 0.19);
        backFace.position.set(gx, height + 0.15, gz - 0.19);
        backFace.rotation.y = Math.PI;
      }
      g.add(frontFace, backFace);
      gantries.add(g);
      this.destructibles.push({
        id: `nhai-gantry-${gantryIdx++}`,
        name: 'NHAI Highway Signboard',
        mesh: g,
        bodies: gBodies,
        cx: gx,
        cz: gz,
        radius: 9.0,
        color: 0x0f3b82,
        destroyed: false,
      });
    };

    // 1. Kartavya Path East (x = 38, z = 14) — Airport, Bharat Petroleum & India Gate
    addGantry(
      38,
      14,
      'z',
      makeBoardTex('NHAI EXPRESSWAY • EASTBOUND', '#0f3b82', '#0b6b3a', [
        '↑ AIRPORT 2KM & TEJAS JET',
        '→ BHARAT PETROLEUM (50m)',
        '← RAM MANDIR TEMPLE',
      ]),
      makeBoardTex('NHAI CITY CORRIDOR • WESTBOUND', '#0f3b82', '#0b6b3a', [
        '↑ INDIA GATE • KARTAVYA PATH',
        '↗ SHRI RAM MANDIR',
        '↑ MARINE DRIVE & RAILWAY FATAK',
      ]),
    );

    // 2. North Avenue (x = 0, z = -126) — Thar Desert, NHAI Toll Plaza & Taj Mahal
    addGantry(
      0,
      -126,
      'x',
      makeBoardTex('NHAI HIGHWAY • NORTHBOUND', '#166534', '#0f3b82', [
        '↑ RAJASTHAN THAR DESERT',
        '↖ NHAI TOLL PLAZA (90m)',
        '↓ RAM MANDIR TEMPLE',
      ]),
      makeBoardTex('NEW DELHI • SOUTHBOUND', '#166534', '#0f3b82', [
        '↑ INDIA GATE • KARTAVYA PATH',
        '↘ SHRI RAM MANDIR',
        '↙ BHARAT PETROLEUM',
      ]),
    );

    // 3. Kartavya Path West (x = -112, z = 14) — Railway Fatak & Marine Drive
    addGantry(
      -112,
      14,
      'z',
      makeBoardTex('WEST CORRIDOR • WATERFRONT', '#0f3b82', '#0b6b3a', [
        '↑ INDIA GATE • KARTAVYA PATH',
        '↑ AIRPORT 2KM & TEJAS JET',
        '↘ BHARAT PETROLEUM',
      ]),
      makeBoardTex('CAUTION • LEVEL CROSSING AHEAD', '#b91c1c', '#0f3b82', [
        '↑ RAILWAY FATAK (16m)',
        '↑ MARINE DRIVE WATERFRONT',
        '↗ SHRI RAM MANDIR',
      ]),
    );

    this.group.add(gantries);
  }
}
