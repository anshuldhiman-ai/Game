import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { makeAsphaltMaps, surfaceMaterial } from './RoadTextures';
import { wetTag } from './WetSurfaces';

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

  private metroTrain!: THREE.Group;
  private metroTime = 0;

  constructor(physics: PhysicsWorld) {
    this.buildMetroViaduct(physics);
    this.buildRajMandirTalkies(physics);
    this.buildBharatFuelStation(physics);
    this.buildIndiaGatePlaza(physics);
    this.buildIndiaGateParking(physics);
    this.buildHighwayFlyover(physics);
    this.buildMarineDriveWaterfront(physics);
    this.buildAirportSpeedTrack(physics);
  }

  /**
   * Advances animated landmark elements (gliding 3-coach Metro train).
   */
  public update(dt: number): void {
    this.metroTime += dt;
    // Smooth back-and-forth glide between z = -88 and z = +88 with gentle station dwell at ends
    const cycle = this.metroTime * 0.24;
    const raw = Math.sin(cycle);
    // Soft-clamp near +/-1 so the train slows smoothly at each end like a station stop
    const eased = Math.tanh(raw * 1.65) / Math.tanh(1.65);
    this.metroTrain.position.z = eased * 88;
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
    physics.addStaticBox(cx, 5.5, cz, 22, 11, 16);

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
    physics.addStaticBox(boothX, 1.4, boothZ, 2.6, 2.8, 2.2);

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
  }

  // ---------------------------------------------------------------------------
  // 3. Bharat Fuel Station (Petrol Pump) at (56, 68) facing -Z
  // ---------------------------------------------------------------------------
  private buildBharatFuelStation(physics: PhysicsWorld): void {
    const station = new THREE.Group();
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
      ctx.font = 'bold 78px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BHARAT FUEL STATION', w / 2, h * 0.58);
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
      physics.addStaticBox(px, 2.75, pz, 0.7, 5.5, 0.7);
    }

    // 4 Fuel dispenser islands arranged in 2 rows x 2 columns
    const islandGeo = new THREE.BoxGeometry(3.2, 0.24, 1.5);
    const pumpBodyGeo = new THREE.BoxGeometry(0.75, 1.75, 0.55);
    const pumpTopGeo = new THREE.BoxGeometry(0.82, 0.35, 0.62);
    const screenMat = new THREE.MeshBasicMaterial({ color: 0x7eff9e });
    const screenGeo = new THREE.PlaneGeometry(0.46, 0.28);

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
      physics.addStaticBox(ix, 0.9, iz, 3.2, 1.8, 1.5);

      // Two fuel pumps per island
      for (const offset of [-0.8, 0.8]) {
        const pump = new THREE.Mesh(pumpBodyGeo, whiteMat);
        pump.position.set(ix + offset, 1.1, iz);
        pump.castShadow = true;
        station.add(pump);

        const cap = new THREE.Mesh(pumpTopGeo, orangeMat);
        cap.position.set(ix + offset, 2.05, iz);
        station.add(cap);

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
    physics.addStaticBox(kioskX, 1.8, kioskZ, 10, 3.6, 4.2);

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
    physics.addStaticBox(pylonX, 3.1, pylonZ, 1.2, 6.2, 0.8);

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
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BHARAT FUEL', w / 2, 35);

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
  }

  // ---------------------------------------------------------------------------
  // 4. India Gate • Rajpath Plaza (0, 0, 122) — Driveable Central Arch
  // ---------------------------------------------------------------------------
  private buildIndiaGatePlaza(physics: PhysicsWorld): void {
    const gz = 122;
    const gate = new THREE.Group();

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

      physics.addStaticBox(px, pierH / 2, gz, pierW + 0.5, pierH, pierD + 0.5);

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
    physics.addStaticBox(jyotiX, 0.45, jyotiZ, 3.0, 0.9, 3.0);

    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.75, 10),
      new THREE.MeshBasicMaterial({ color: 0xffaa22 }),
    );
    flame.position.set(jyotiX, 1.3, jyotiZ);
    gate.add(flame);

    this.group.add(gate);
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

    // Support pillars under the flyover
    for (const pz of [-34, -12, 12, 34]) {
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
  // 6. Marine Drive Waterfront & Tetrapods (west edge, x = -112..-148)
  // ---------------------------------------------------------------------------
  private buildMarineDriveWaterfront(physics: PhysicsWorld): void {
    const seaMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b4f7a,
      roughness: 0.14,
      metalness: 0.15,
      clearcoat: 0.85,
    });
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(46, 260), seaMat);
    sea.rotation.x = -Math.PI / 2;
    sea.position.set(-132, 0.04, 0);
    sea.receiveShadow = true;
    this.group.add(sea);

    // Coastal promenade seawall along x = -109
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xc2b8a3, roughness: 0.88 });
    const promenade = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.45, 250), wallMat);
    promenade.position.set(-108.5, 0.225, 0);
    promenade.receiveShadow = true;
    this.group.add(promenade);

    const seawall = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.05, 250), wallMat);
    seawall.position.set(-110.5, 0.525, 0);
    seawall.castShadow = true;
    this.group.add(seawall);
    physics.addStaticBox(-110.5, 0.525, 0, 0.65, 1.05, 250);

    // Coastal concrete tetrapods along the water's edge
    const tetraGeo = new THREE.OctahedronGeometry(0.85, 0);
    for (let z = -110; z <= 110; z += 5.5) {
      const pod = new THREE.Mesh(tetraGeo, wallMat);
      pod.position.set(-112.2 + Math.sin(z) * 0.4, 0.45, z);
      pod.rotation.set(z * 0.3, z * 0.7, 0);
      this.group.add(pod);
    }
  }

  // ---------------------------------------------------------------------------
  // 7. India Gate Parking Plaza (x = 28, z = 112) — All Vehicles Accessible Here
  // ---------------------------------------------------------------------------
  private buildIndiaGateParking(physics: PhysicsWorld): void {
    const px = 31;
    const pz = 104;
    const lot = new THREE.Group();

    const tarmacMat = surfaceMaterial(makeAsphaltMaps(), { repeatX: 3, repeatY: 3 });
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.65 });
    const curbMat = new THREE.MeshStandardMaterial({ color: 0xd6d2c8, roughness: 0.82 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.35 });

    const tarmac = new THREE.Mesh(new THREE.BoxGeometry(36, 0.06, 28), tarmacMat);
    tarmac.position.set(px, 0.03, pz);
    tarmac.receiveShadow = true;
    lot.add(tarmac);

    // West Row (x = 22): 4 ordered car/SUV bays (well inside z < 120 world wall)
    for (const lineZ of [91, 97, 103, 109, 115]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.02, 0.16), lineMat);
      line.position.set(22, 0.07, lineZ);
      lot.add(line);
    }
    for (const bayZ of [94, 100, 106, 112]) {
      const stop = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 2.2), curbMat);
      stop.position.set(25.8, 0.09, bayZ);
      lot.add(stop);
    }

    // East Row (x = 39): Wide heavy-vehicle bays (Auto, Bulldozer, Volvo Bus v1 & v2)
    for (const lineZ of [90, 96.5, 103.5, 110.5, 117.5]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(13.2, 0.02, 0.18), lineMat);
      line.position.set(39.5, 0.07, lineZ);
      lot.add(line);
    }
    for (const bayZ of [93, 100, 107, 114]) {
      const stop = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.08, 2.4), curbMat);
      stop.position.set(47.2, 0.09, bayZ);
      lot.add(stop);
    }

    // Center drive-aisle dashed guide line
    for (let z = 92; z <= 116; z += 4) {
      const dash = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.02, 1.8), lineMat);
      dash.position.set(30.2, 0.07, z);
      lot.add(dash);
    }

    // Entrance Gantry Sign at West entrance (x = 13.5, z = 104)
    for (const zOff of [-3.4, 3.4]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 4.4, 10), poleMat);
      post.position.set(13.2, 2.2, pz + zOff);
      post.castShadow = true;
      lot.add(post);
      physics.addStaticBox(13.2, 2.2, pz + zOff, 0.35, 4.4, 0.35);
    }

    const signTex = makeCanvasTexture(512, 128, (ctx, w, h) => {
      ctx.fillStyle = '#0f2942';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 6;
      ctx.strokeRect(4, 4, w - 8, h - 8);
      ctx.fillStyle = '#facc15';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('INDIA GATE PARKING', w / 2, h * 0.42);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText('P • ALL VEHICLES AVAILABLE HERE', w / 2, h * 0.76);
    });

    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 1.4, 7.2),
      new THREE.MeshBasicMaterial({ map: signTex }),
    );
    board.position.set(13.2, 4.4, pz);
    lot.add(board);

    this.group.add(lot);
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
    const amberLightMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    const redLightMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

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

    // Runway edge lights (instanced)
    const lightCount = 80;
    const lightGeo = new THREE.BoxGeometry(0.32, 0.22, 0.32);
    const edgeLights = new THREE.InstancedMesh(lightGeo, amberLightMat, lightCount * 2);
    let li = 0;
    for (let i = 0; i < lightCount; i++) {
      const lz = 20 + i * 25;
      for (const side of [-1, 1]) {
        dDummy.position.set(rx + side * (rw / 2 + 0.6), 0.11, lz);
        dDummy.rotation.set(0, 0, 0);
        dDummy.updateMatrix();
        edgeLights.setMatrixAt(li++, dDummy.matrix);
      }
    }
    track.add(edgeLights);

    // Red end-of-runway warning lights at z = 2005
    for (let kx = -9; kx <= 9; kx += 3) {
      const rl = new THREE.Mesh(lightGeo, redLightMat);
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

    // Concrete safety walls along Runway sides & both ends so cars never fall off into the void
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.88 });
    const sideWalls: Array<[number, number, number, number]> = [
      // West side wall split around the z = 2..26 connector road
      [rx - rw / 2 - 2.0, -2, 1.2, 8],
      [rx - rw / 2 - 2.0, 1022, 1.2, 1992],
      // East side wall continuous
      [rx + rw / 2 + 2.0, 1006, 1.2, 2024],
      // North start wall & South 2km end wall
      [rx, -6, rw + 5, 1.5],
      [rx, 2018, rw + 5, 1.8],
    ];
    for (const [wx, wz, ww, wd] of sideWalls) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(ww, 2.2, wd), wallMat);
      wall.position.set(wx, 1.1, wz);
      wall.receiveShadow = true;
      track.add(wall);
      physics.addStaticBox(wx, 1.1, wz, ww, 2.2, wd);
    }

    this.group.add(track);
  }
}
