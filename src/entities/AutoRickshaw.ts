import * as THREE from 'three';

/**
 * Visual-only auto-rickshaw.
 *
 * Used for AI street traffic and for other players' avatars in multiplayer,
 * both of which are moved along scripted paths rather than simulated. The
 * player's own drivable auto is the `Vehicle` class with real physics.
 */
export class AutoRickshaw {
  public readonly group = new THREE.Group();
  public readonly seatAnchor = new THREE.Object3D();

  public yaw = 0;
  public speed = 0;
  public steerAngle = 0;

  private frontForkPivot = new THREE.Group();
  private frontWheel = new THREE.Group();
  private rearLeftWheel = new THREE.Group();
  private rearRightWheel = new THREE.Group();

  constructor(x = 0, z = 14) {
    this.group.position.set(x, 0, z);
    this.buildMesh();
  }

  private makeWheel(): THREE.Group {
    const wheelGroup = new THREE.Group();
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.88 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 });

    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.16, 20), tireMat);
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;

    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.17, 12), rimMat);
    rim.rotation.z = Math.PI / 2;

    wheelGroup.add(tire, rim);
    return wheelGroup;
  }

  private buildMesh(): void {
    const greenPaint = new THREE.MeshPhysicalMaterial({
      color: 0x116b35,
      roughness: 0.28,
      metalness: 0.25,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });
    const yellowPaint = new THREE.MeshPhysicalMaterial({
      color: 0xf4c430,
      roughness: 0.32,
      metalness: 0.15,
      clearcoat: 0.7,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c2026, roughness: 0.82 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x2a1f1a, roughness: 0.75 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xbce3ff,
      transparent: true,
      opacity: 0.42,
      roughness: 0.08,
      metalness: 0.1,
      transmission: 0.35,
    });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.18 });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xfff8dc,
      emissive: 0xffe49e,
      emissiveIntensity: 1.2,
    });
    const taillightMat = new THREE.MeshStandardMaterial({
      color: 0xff2d20,
      emissive: 0xcc1100,
      emissiveIntensity: 0.9,
    });

    // Lower chassis & curved side floorboard
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.14, 1.95), darkMat);
    chassis.position.set(0, 0.36, -0.22);
    chassis.castShadow = true;
    this.group.add(chassis);

    // Sculpted Bajaj-style rear cabin with rounded corner fenders
    const rearBody = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.64, 1.32), greenPaint);
    rearBody.position.set(0, 0.74, -0.58);
    rearBody.castShadow = true;
    this.group.add(rearBody);

    for (const side of [-0.66, 0.66]) {
      const fender = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.24, 0.22, 14, 1, false, 0, Math.PI),
        greenPaint,
      );
      fender.rotation.z = Math.PI / 2;
      fender.position.set(side, 0.38, -0.88);
      this.group.add(fender);

      // Curved chrome side grab rail
      const grabRail = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.92, 8), chromeMat);
      grabRail.rotation.x = Math.PI / 2;
      grabRail.position.set(side * 1.05, 1.12, -0.52);
      this.group.add(grabRail);
    }

    // Iconic yellow waist band
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.39, 0.14, 1.34), yellowPaint);
    stripe.position.set(0, 0.92, -0.58);
    this.group.add(stripe);

    // Curved Bajaj front apron/nose & chrome headlight bezel
    const frontCowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 0.78, 18), greenPaint);
    frontCowl.position.set(0, 0.84, 0.92);
    frontCowl.castShadow = true;
    this.group.add(frontCowl);

    const yellowNose = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.46, 0.16, 18), yellowPaint);
    yellowNose.position.set(0, 1.14, 0.92);
    this.group.add(yellowNose);

    const mudguard = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 0.24, 16, 1, false, 0, Math.PI),
      yellowPaint,
    );
    mudguard.rotation.z = Math.PI / 2;
    mudguard.rotation.y = Math.PI / 2;
    mudguard.position.set(0, 0.38, 1.05);
    this.group.add(mudguard);

    // Windshield & wiper
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.66, 0.04), glassMat);
    windshield.position.set(0, 1.48, 0.9);
    windshield.rotation.x = -0.18;
    this.group.add(windshield);

    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.02, 0.02), darkMat);
    wiper.position.set(0.08, 1.28, 0.94);
    wiper.rotation.z = 0.25;
    this.group.add(wiper);

    // Authentic Arched Black Rexine/Canvas Canopy Roof
    const canvasMat = new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.92 });
    const canopyArch = new THREE.Mesh(
      new THREE.CylinderGeometry(0.74, 0.74, 2.18, 16, 1, false, 0, Math.PI),
      canvasMat,
    );
    canopyArch.rotation.z = Math.PI / 2;
    canopyArch.rotation.y = Math.PI / 2;
    canopyArch.scale.set(1, 0.42, 1);
    canopyArch.position.set(0, 1.78, -0.18);
    canopyArch.castShadow = true;
    this.group.add(canopyArch);

    // Rear canvas curtain with clear plastic window
    const rearCurtain = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.72, 0.06), canvasMat);
    rearCurtain.position.set(0, 1.42, -1.24);
    this.group.add(rearCurtain);

    const rearWindow = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.32, 0.08), glassMat);
    rearWindow.position.set(0, 1.46, -1.24);
    this.group.add(rearWindow);

    // Roof support pillars
    const pillarGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.78, 10);
    const pillarPositions: Array<[number, number, number]> = [
      [-0.65, 1.44, -1.2],
      [0.65, 1.44, -1.2],
      [-0.48, 1.46, 0.84],
      [0.48, 1.46, 0.84],
    ];
    for (const [px, py, pz] of pillarPositions) {
      const pillar = new THREE.Mesh(pillarGeo, darkMat);
      pillar.position.set(px, py, pz);
      this.group.add(pillar);
    }

    // Leather seats, passenger backrest & fare meter
    const driverSeat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.16, 0.44), leatherMat);
    driverSeat.position.set(0, 0.62, 0.26);
    this.group.add(driverSeat);

    const passengerSeat = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.22, 0.55), leatherMat);
    passengerSeat.position.set(0, 0.7, -0.82);
    this.group.add(passengerSeat);

    const passengerBack = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.42, 0.12), leatherMat);
    passengerBack.position.set(0, 0.96, -1.12);
    this.group.add(passengerBack);

    const fareMeter = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.1), darkMat);
    fareMeter.position.set(0.35, 1.18, 0.72);
    this.group.add(fareMeter);

    this.seatAnchor.position.set(0, 0.62, 0.26);
    this.group.add(this.seatAnchor);

    // Chrome Headlight, Amber Indicators & Rear Spare Tire
    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.07, 16), chromeMat);
    bezel.rotation.x = Math.PI / 2;
    bezel.position.set(0, 0.86, 1.36);
    this.group.add(bezel);

    const headlight = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.09, 16), headlightMat);
    headlight.rotation.x = Math.PI / 2;
    headlight.position.set(0, 0.86, 1.38);
    this.group.add(headlight);

    const amberMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xd97706, emissiveIntensity: 0.9 });
    for (const side of [-0.36, 0.36]) {
      const ind = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), amberMat);
      ind.position.set(side, 0.96, 1.28);
      this.group.add(ind);
    }

    // Rear spare wheel & commercial plate
    const spareWheel = this.makeWheel();
    spareWheel.rotation.y = Math.PI / 2;
    spareWheel.scale.setScalar(0.85);
    spareWheel.position.set(0.28, 0.76, -1.28);
    this.group.add(spareWheel);

    const leftTail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.05), taillightMat);
    leftTail.position.set(-0.52, 0.7, -1.26);
    const rightTail = leftTail.clone();
    rightTail.position.x = 0.52;
    this.group.add(leftTail, rightTail);

    // Wheels
    this.rearLeftWheel = this.makeWheel();
    this.rearLeftWheel.position.set(-0.68, 0.26, -0.88);

    this.rearRightWheel = this.makeWheel();
    this.rearRightWheel.position.set(0.68, 0.26, -0.88);

    this.frontForkPivot.position.set(0, 0.26, 1.05);
    this.frontWheel = this.makeWheel();

    const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.72, 10), chromeMat);
    handlebar.rotation.z = Math.PI / 2;
    handlebar.position.set(0, 0.78, -0.45);

    this.frontForkPivot.add(this.frontWheel, handlebar);
    this.group.add(this.rearLeftWheel, this.rearRightWheel, this.frontForkPivot);
  }

  /** Spin and steer the wheels to match the current speed and steering. */
  public applyVisualWheels(dt: number): void {
    this.frontForkPivot.rotation.y = this.steerAngle;
    const spin = (this.speed / 0.26) * dt;
    this.frontWheel.rotation.x += spin;
    this.rearLeftWheel.rotation.x += spin;
    this.rearRightWheel.rotation.x += spin;
  }

  public setGiantScale(scale: number): void {
    this.group.scale.setScalar(scale);
  }
}