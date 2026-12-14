import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { InputState } from '../types';

/** Jacket colours, so remote players are told apart at a glance. */
export interface CharacterAppearance {
  jacket: string;
  jacketAccent: string;
}

export const DEFAULT_APPEARANCE: CharacterAppearance = {
  jacket: '#111827',
  jacketAccent: '#f59e0b',
};

/** A stable colour per player id, so the same friend always wears the same jacket. */
export function appearanceForId(id: string): CharacterAppearance {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  const palette: CharacterAppearance[] = [
    { jacket: '#7f1d1d', jacketAccent: '#fca5a5' },
    { jacket: '#14532d', jacketAccent: '#86efac' },
    { jacket: '#3b0764', jacketAccent: '#d8b4fe' },
    { jacket: '#0c4a6e', jacketAccent: '#7dd3fc' },
    { jacket: '#78350f', jacketAccent: '#fcd34d' },
    { jacket: '#831843', jacketAccent: '#f9a8d4' },
    { jacket: '#1e293b', jacketAccent: '#cbd5e1' },
  ];
  return palette[Math.abs(hash) % palette.length];
}

function makeFabricTexture(baseHex: string, stripeHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 64, 64);

  ctx.fillStyle = stripeHex;
  ctx.globalAlpha = 0.06;
  for (let i = 0; i < 64; i += 4) {
    ctx.fillRect(i, 0, 1, 64);
    ctx.fillRect(0, i, 64, 1);
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class MaleCharacter {
  public readonly group = new THREE.Group();
  public yaw = 0;
  public velocityY = 0;
  public speed = 0;
  public isGrounded = true;
  public isSeated = false;
  public isSprinting = false;
  public isCrouching = false;
  public gaitPhase = 0;
  public steerInput = 0;
  public transitionMode: 'none' | 'entering' | 'exiting' = 'none';
  public transitionProgress = 0;
  public collider: RAPIER.Collider | null = null;

  private body: RAPIER.RigidBody | null = null;
  private controller: RAPIER.KinematicCharacterController | null = null;
  private slapTimer = 0;
  private throwTimer = 0;
  private fireRecoilTimer = 0;
  private aimPitch = 0;
  public battleMode = false;
  public isCookingGrenade = false;
  private muzzleFlash!: THREE.Mesh;

  // Smooth articulated human skeleton
  private rootVisual = new THREE.Group();
  private pelvisGroup = new THREE.Group();
  private torsoGroup = new THREE.Group();
  private headGroup = new THREE.Group();

  private leftShoulder = new THREE.Group();
  private leftElbow = new THREE.Group();
  private rightShoulder = new THREE.Group();
  private rightElbow = new THREE.Group();

  private leftHip = new THREE.Group();
  private leftKnee = new THREE.Group();
  private leftAnkle = new THREE.Group();

  private rightHip = new THREE.Group();
  private rightKnee = new THREE.Group();
  private rightAnkle = new THREE.Group();
  private battleWeapon = new THREE.Group();

  private idleTime = 0;
  private prevYaw = 0;
  private turnLean = 0;
  private headLookYaw = 0;
  private headLookPitch = 0;
  private prevPos = new THREE.Vector3(3.2, 0.15, 22);
  private physPos = new THREE.Vector3(3.2, 0.15, 22);

  constructor(physics?: PhysicsWorld, appearance: CharacterAppearance = DEFAULT_APPEARANCE) {
    if (physics) {
      const ctrl = physics.createCharacterController();
      this.body = ctrl.body;
      this.collider = ctrl.collider;
      this.controller = ctrl.controller;
      this.group.position.set(3.2, 0.15, 22);
    }
    this.buildRealisticHuman(appearance);
  }

  private buildRealisticHuman(appearance: CharacterAppearance): void {
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xc68b59, roughness: 0.68 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x1b1614, roughness: 0.85 });
    const jacketTex = makeFabricTexture(appearance.jacket, appearance.jacketAccent);
    const jacketMat = new THREE.MeshStandardMaterial({ map: jacketTex, roughness: 0.76 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: 0xf7efe4, roughness: 0.82 });
    const saffronMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.65 });
    const pantsTex = makeFabricTexture('#252f3d', '#94a3b8');
    const pantsMat = new THREE.MeshStandardMaterial({ map: pantsTex, roughness: 0.84 });
    const beltMat = new THREE.MeshStandardMaterial({ color: 0x4a2c18, roughness: 0.58 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a438, metalness: 0.85, roughness: 0.25 });
    const shoeUpperMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 });
    const shoeSoleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.75 });
    const eyeWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25 });
    const eyeIrisMat = new THREE.MeshStandardMaterial({ color: 0x1b1410, roughness: 0.15 });

    this.group.add(this.rootVisual);

    // Smooth Pelvis (hips)
    this.pelvisGroup.position.set(0, 0.92, 0);
    this.rootVisual.add(this.pelvisGroup);

    const pelvisMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.165, 0.16, 14), pantsMat);
    pelvisMesh.scale.set(1.08, 1, 0.72);
    pelvisMesh.castShadow = true;
    this.pelvisGroup.add(pelvisMesh);

    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.162, 0.162, 0.042, 14), beltMat);
    belt.scale.set(1.08, 1, 0.74);
    belt.position.y = 0.065;
    this.pelvisGroup.add(belt);

    const buckle = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.015, 10), brassMat);
    buckle.rotation.x = Math.PI / 2;
    buckle.position.set(0, 0.065, 0.118);
    this.pelvisGroup.add(buckle);

    // Tapered Athletic Torso (broad shoulders -> trim waist)
    this.torsoGroup.position.set(0, 0.08, 0);
    this.pelvisGroup.add(this.torsoGroup);

    const torsoCore = new THREE.Mesh(new THREE.CylinderGeometry(0.195, 0.155, 0.52, 16), jacketMat);
    torsoCore.scale.set(1.06, 1, 0.68);
    torsoCore.position.y = 0.26;
    torsoCore.castShadow = true;
    this.torsoGroup.add(torsoCore);

    // Rounded shoulder deltoid bridge
    const chestBridge = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.28, 6, 12), jacketMat);
    chestBridge.rotation.z = Math.PI / 2;
    chestBridge.position.set(0, 0.45, -0.01);
    chestBridge.castShadow = true;
    this.torsoGroup.add(chestBridge);

    // Crisp inner kurta/shirt V-front
    const innerShirt = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.055, 0.48, 12), shirtMat);
    innerShirt.scale.set(1, 1, 0.5);
    innerShirt.position.set(0, 0.26, 0.1);
    this.torsoGroup.add(innerShirt);

    // Mandarin collar
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.092, 0.065, 14), jacketMat);
    collar.position.set(0, 0.54, 0);
    this.torsoGroup.add(collar);

    // Gold buttons
    for (let i = 0; i < 4; i++) {
      const btn = new THREE.Mesh(new THREE.SphereGeometry(0.01, 8, 8), brassMat);
      btn.position.set(0, 0.42 - i * 0.085, 0.132);
      this.torsoGroup.add(btn);
    }

    // Saffron pocket square
    const pocketSquare = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.012, 3), saffronMat);
    pocketSquare.rotation.x = Math.PI / 2;
    pocketSquare.position.set(0.11, 0.39, 0.125);
    this.torsoGroup.add(pocketSquare);

    // Smooth Neck & Sculpted Realistic Head (zero cubes!)
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, 0.11, 12), skinMat);
    neck.position.set(0, 0.57, 0);
    this.torsoGroup.add(neck);

    this.headGroup.position.set(0, 0.62, 0);
    this.torsoGroup.add(this.headGroup);

    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.112, 18, 14), skinMat);
    cranium.scale.set(0.92, 1.12, 0.98);
    cranium.position.y = 0.12;
    cranium.castShadow = true;
    this.headGroup.add(cranium);

    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 10), skinMat);
    jaw.scale.set(0.92, 0.85, 0.92);
    jaw.position.set(0, 0.06, 0.022);
    this.headGroup.add(jaw);

    // Smooth Hair Cap & Top Volume
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.116, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    hairCap.scale.set(0.94, 1.1, 1.02);
    hairCap.position.set(0, 0.13, -0.012);
    hairCap.rotation.x = -0.18;
    hairCap.castShadow = true;
    this.headGroup.add(hairCap);

    // Light contoured beard
    const beard = new THREE.Mesh(new THREE.SphereGeometry(0.087, 14, 10, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.55), hairMat);
    beard.scale.set(0.93, 0.86, 0.94);
    beard.position.set(0, 0.062, 0.025);
    this.headGroup.add(beard);

    // Eyes, Brows, Ears, Nose
    for (const side of [-1, 1]) {
      const eyeWhite = new THREE.Mesh(new THREE.SphereGeometry(0.017, 10, 8), eyeWhiteMat);
      eyeWhite.scale.set(1.25, 0.72, 0.55);
      eyeWhite.position.set(side * 0.042, 0.125, 0.098);
      this.headGroup.add(eyeWhite);

      const iris = new THREE.Mesh(new THREE.SphereGeometry(0.009, 8, 8), eyeIrisMat);
      iris.position.set(side * 0.042, 0.125, 0.106);
      this.headGroup.add(iris);

      const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.028, 4, 6), hairMat);
      brow.rotation.z = Math.PI / 2 + side * -0.08;
      brow.position.set(side * 0.042, 0.148, 0.102);
      this.headGroup.add(brow);

      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 8), skinMat);
      ear.scale.set(0.45, 1.15, 0.72);
      ear.position.set(side * 0.104, 0.11, -0.005);
      this.headGroup.add(ear);
    }

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.042, 8), skinMat);
    nose.rotation.x = Math.PI * 0.35;
    nose.position.set(0, 0.105, 0.114);
    this.headGroup.add(nose);

    // DJ Alok Sunglasses & Glowing DJ Headphones
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.25, metalness: 0.8 });
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.1, metalness: 0.9, emissive: 0x0ea5e9, emissiveIntensity: 0.22 });
    const djGoldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.85, emissive: 0xf59e0b, emissiveIntensity: 0.35 });
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.008, 0.012), frameMat);
    bridge.position.set(0, 0.128, 0.114);
    this.headGroup.add(bridge);
    for (const side of [-1, 1]) {
      const lens = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.024, 0.01), lensMat);
      lens.position.set(side * 0.042, 0.126, 0.114);
      this.headGroup.add(lens);

      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.024, 14), frameMat);
      cup.rotation.z = Math.PI / 2;
      cup.position.set(side * 0.116, 0.118, -0.005);
      this.headGroup.add(cup);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.004, 8, 16), djGoldMat);
      ring.rotation.y = Math.PI / 2;
      ring.position.set(side * 0.129, 0.118, -0.005);
      this.headGroup.add(ring);
    }
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.118, 0.01, 8, 20, Math.PI), frameMat);
    band.position.set(0, 0.122, -0.005);
    this.headGroup.add(band);

    // Smooth Articulated Arms with rounded shoulders, elbows & sculpted hands
    const buildArm = (
      side: -1 | 1,
      shoulderPivot: THREE.Group,
      elbowPivot: THREE.Group,
    ): void => {
      shoulderPivot.position.set(side * 0.22, 0.46, 0);
      this.torsoGroup.add(shoulderPivot);

      const shoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.062, 12, 10), jacketMat);
      shoulderPivot.add(shoulderCap);

      const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.046, 0.27, 12), jacketMat);
      upperArm.position.y = -0.135;
      upperArm.castShadow = true;
      shoulderPivot.add(upperArm);

      elbowPivot.position.set(0, -0.27, 0);
      shoulderPivot.add(elbowPivot);

      const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.044, 10, 8), shirtMat);
      elbowPivot.add(elbowCap);

      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.044, 0.055, 12), shirtMat);
      cuff.position.y = -0.025;
      elbowPivot.add(cuff);

      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.033, 0.22, 12), skinMat);
      forearm.position.y = -0.14;
      forearm.castShadow = true;
      elbowPivot.add(forearm);

      if (side === -1) {
        const watch = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.024, 12), brassMat);
        watch.position.y = -0.22;
        elbowPivot.add(watch);
      }

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), skinMat);
      hand.scale.set(0.68, 1.25, 0.95);
      hand.position.set(0, -0.27, 0.01);
      hand.castShadow = true;
      elbowPivot.add(hand);
    };

    buildArm(-1, this.leftShoulder, this.leftElbow);
    buildArm(1, this.rightShoulder, this.rightElbow);

    // Smooth Articulated Legs with rounded knees & sculpted sneakers
    const buildLeg = (
      side: -1 | 1,
      hipPivot: THREE.Group,
      kneePivot: THREE.Group,
      anklePivot: THREE.Group,
    ): void => {
      hipPivot.position.set(side * 0.095, -0.04, 0);
      this.pelvisGroup.add(hipPivot);

      const hipCap = new THREE.Mesh(new THREE.SphereGeometry(0.074, 10, 8), pantsMat);
      hipPivot.add(hipCap);

      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.076, 0.06, 0.41, 12), pantsMat);
      thigh.position.y = -0.205;
      thigh.castShadow = true;
      hipPivot.add(thigh);

      kneePivot.position.set(0, -0.41, 0);
      hipPivot.add(kneePivot);

      const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 8), pantsMat);
      kneePivot.add(kneeCap);

      const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.044, 0.39, 12), pantsMat);
      shin.position.y = -0.195;
      shin.castShadow = true;
      kneePivot.add(shin);

      anklePivot.position.set(0, -0.39, 0);
      kneePivot.add(anklePivot);

      // Sculpted rounded sneaker
      const shoeUpper = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.115, 6, 10), shoeUpperMat);
      shoeUpper.rotation.x = Math.PI / 2;
      shoeUpper.scale.set(1.05, 1, 0.72);
      shoeUpper.position.set(0, -0.025, 0.045);
      shoeUpper.castShadow = true;
      anklePivot.add(shoeUpper);

      const shoeSole = new THREE.Mesh(new THREE.CapsuleGeometry(0.049, 0.12, 6, 10), shoeSoleMat);
      shoeSole.rotation.x = Math.PI / 2;
      shoeSole.scale.set(1.08, 1, 0.36);
      shoeSole.position.set(0, -0.052, 0.045);
      anklePivot.add(shoeSole);

      const shoeAccent = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), saffronMat);
      shoeAccent.scale.set(1.2, 0.45, 0.9);
      shoeAccent.position.set(0, -0.022, 0.095);
      anklePivot.add(shoeAccent);
    };

    buildLeg(-1, this.leftHip, this.leftKnee, this.leftAnkle);
    buildLeg(1, this.rightHip, this.rightKnee, this.rightAnkle);

    // Low-poly AK-47 silhouette attached to the right hand. It is deliberately
    // built from simple parts so it remains visible and cheap at multiplayer
    // scale, while still reading clearly as a rifle in the third-person view.
    const gunMetal = new THREE.MeshStandardMaterial({ color: 0x20252b, metalness: 0.78, roughness: 0.28 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b351d, roughness: 0.7 });
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.075, 0.34), gunMetal);
    receiver.position.z = 0.08;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), gunMetal);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = 0.45;
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.25), wood);
    stock.position.z = -0.2;
    stock.rotation.x = -0.12;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.15, 0.045), wood);
    grip.position.set(0, -0.09, 0.03);
    grip.rotation.x = -0.22;
    const magazine = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.18, 0.055), gunMetal);
    magazine.position.set(0, -0.09, 0.16);
    magazine.rotation.x = -0.18;
    this.battleWeapon.add(receiver, barrel, stock, grip, magazine);
    this.muzzleFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.95 }),
    );
    this.muzzleFlash.position.set(0, 0.015, 0.54);
    this.muzzleFlash.visible = false;
    this.battleWeapon.add(this.muzzleFlash);
    this.battleWeapon.position.set(0.03, -0.28, 0.12);
    this.battleWeapon.rotation.x = -0.08;
    this.rightElbow.add(this.battleWeapon);
    this.battleWeapon.visible = false;

    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.receiveShadow = true;
      }
    });
  }

  public triggerSlap(): void {
    this.slapTimer = 0.34;
  }

  public triggerThrow(): void {
    this.throwTimer = 0.42;
  }

  public triggerFire(): void {
    this.fireRecoilTimer = 0.14;
  }

  public setAimPitch(pitch: number): void {
    this.aimPitch = THREE.MathUtils.clamp(pitch, -0.65, 0.65);
  }

  public setBattleMode(enabled: boolean): void {
    this.battleMode = enabled;
    this.battleWeapon.visible = enabled && !this.isSeated;
  }

  public teleport(x: number, y: number, z: number): void {
    if (this.body) {
      this.body.setTranslation({ x, y: y + 0.85, z }, true);
      this.body.setNextKinematicTranslation({ x, y: y + 0.85, z });
    }
    this.velocityY = 0;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.speed = 0;
    this.isSprinting = false;
    this.prevPos.set(x, y, z);
    this.physPos.set(x, y, z);
    this.group.position.set(x, y, z);
    this.group.rotation.x = 0;
  }

  private knockVelX = 0;
  private knockVelZ = 0;

  public launch(vx: number, vy: number, vz: number): void {
    this.knockVelX = vx;
    this.knockVelZ = vz;
    this.velocityY = vy;
    this.isGrounded = false;
  }

  public update(dt: number, input: InputState, cameraYaw: number): void {
    if (this.transitionMode !== 'none') {
      this.applyVehicleTransitionPose(dt);
      return;
    }

    if (this.isSeated) {
      this.isSprinting = false;
      this.applySeatedPose(dt);
      return;
    }

    let moveX = 0;
    let moveZ = 0;
    if (input.forward) moveZ -= 1;
    if (input.backward) moveZ += 1;
    if (input.left) moveX -= 1;
    if (input.right) moveX += 1;

    const len = Math.hypot(moveX, moveZ);
    this.isCrouching = Boolean(input.crouch) && (len > 0 || this.battleMode);
    this.isSprinting = len > 0 && input.sprint && !this.isCrouching;
    const targetSpeed = len > 0 ? (this.isCrouching ? 1.8 : this.isSprinting ? 8.4 : 3.6) : 0;
    this.speed = THREE.MathUtils.lerp(this.speed, targetSpeed, Math.min(1, dt * 14));

    let worldMoveX = 0;
    let worldMoveZ = 0;

    if (len > 0) {
      moveX /= len;
      moveZ /= len;

      const sin = Math.sin(cameraYaw);
      const cos = Math.cos(cameraYaw);
      worldMoveX = moveX * cos + moveZ * sin;
      worldMoveZ = -moveX * sin + moveZ * cos;

      if (!this.battleMode) {
        const targetYaw = Math.atan2(worldMoveX, worldMoveZ);
        let diff = targetYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.yaw += diff * Math.min(1, dt * 15);
      }
    }

    if (this.battleMode && !this.isSeated) {
      // In Battle Mode, character always faces the crosshair aim direction for true strafe + manual aim
      const aimYaw = cameraYaw + Math.PI;
      let diff = aimYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 22);
    }

    if (this.body && this.collider && this.controller) {
      this.isGrounded = this.controller.computedGrounded();
      if (input.jump && this.isGrounded) {
        this.velocityY = 7.4;
        this.isGrounded = false;
      }
      if (!this.isGrounded) {
        this.velocityY -= 19.6 * dt;
      } else if (this.velocityY < 0) {
        this.velocityY = -0.5;
      }

      const desiredTranslation = {
        x: (worldMoveX * this.speed + this.knockVelX) * dt,
        y: this.velocityY * dt,
        z: (worldMoveZ * this.speed + this.knockVelZ) * dt,
      };
      const knockDecay = Math.min(1, dt * (this.isGrounded ? 7.5 : 1.2));
      this.knockVelX = THREE.MathUtils.lerp(this.knockVelX, 0, knockDecay);
      this.knockVelZ = THREE.MathUtils.lerp(this.knockVelZ, 0, knockDecay);

      this.prevPos.copy(this.physPos);
      this.controller.computeColliderMovement(this.collider, desiredTranslation);
      const corrected = this.controller.computedMovement();
      const pos = this.body.translation();
      const nx = pos.x + corrected.x;
      const ny = Math.max(0.85, pos.y + corrected.y);
      const nz = pos.z + corrected.z;
      this.body.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
      this.physPos.set(nx, ny - 0.85, nz);
    }

    this.group.rotation.y = this.yaw;
    const knockMag = Math.hypot(this.knockVelX, this.knockVelZ);
    this.group.rotation.x = knockMag > 0.6 ? THREE.MathUtils.lerp(this.group.rotation.x, -0.55, Math.min(1, dt * 10)) : THREE.MathUtils.lerp(this.group.rotation.x, 0, Math.min(1, dt * 10));

    let yawDelta = this.yaw - this.prevYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    this.prevYaw = this.yaw;
    this.turnLean = THREE.MathUtils.lerp(
      this.turnLean,
      THREE.MathUtils.clamp(-yawDelta * 2.5, -0.14, 0.14),
      Math.min(1, dt * 10),
    );

    this.updateHumanAnimation(dt, cameraYaw);
  }

  public interpolateVisual(alpha: number): void {
    if (!this.body || this.isSeated || this.transitionMode !== 'none') return;
    this.group.position.lerpVectors(this.prevPos, this.physPos, alpha);
  }

  private updateHumanAnimation(dt: number, cameraYaw: number): void {
    this.idleTime += dt;
    if (this.slapTimer > 0) {
      this.slapTimer = Math.max(0, this.slapTimer - dt);
    }
    if (this.throwTimer > 0) {
      this.throwTimer = Math.max(0, this.throwTimer - dt);
    }
    if (this.fireRecoilTimer > 0) {
      this.fireRecoilTimer = Math.max(0, this.fireRecoilTimer - dt);
    }
    if (this.muzzleFlash) {
      this.muzzleFlash.visible = this.fireRecoilTimer > 0.06 && this.battleWeapon.visible;
    }

    let desiredHeadYaw = cameraYaw + Math.PI - this.yaw;
    while (desiredHeadYaw > Math.PI) desiredHeadYaw -= Math.PI * 2;
    while (desiredHeadYaw < -Math.PI) desiredHeadYaw += Math.PI * 2;
    desiredHeadYaw = THREE.MathUtils.clamp(desiredHeadYaw, -0.65, 0.65);

    if (!this.isGrounded) {
      const blend = Math.min(1, dt * 10);
      this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.96, blend);
      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.14, blend);
      this.leftHip.rotation.x = THREE.MathUtils.lerp(this.leftHip.rotation.x, -0.45, blend);
      this.leftKnee.rotation.x = THREE.MathUtils.lerp(this.leftKnee.rotation.x, 0.65, blend);
      this.rightHip.rotation.x = THREE.MathUtils.lerp(this.rightHip.rotation.x, -0.25, blend);
      this.rightKnee.rotation.x = THREE.MathUtils.lerp(this.rightKnee.rotation.x, 0.45, blend);
      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(this.leftShoulder.rotation.x, -0.5, blend);
      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(this.rightShoulder.rotation.x, -0.5, blend);
      this.leftElbow.rotation.x = THREE.MathUtils.lerp(this.leftElbow.rotation.x, -0.7, blend);
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(this.rightElbow.rotation.x, -0.7, blend);
      return;
    }

    if (this.speed > 0.25) {
      const sprintBlend = THREE.MathUtils.clamp((this.speed - 3.6) / 4.8, 0, 1);
      const cadence = THREE.MathUtils.lerp(2.35, 2.0, sprintBlend);
      this.gaitPhase += this.speed * cadence * dt;
      const p = this.gaitPhase;

      const strideAmp = THREE.MathUtils.lerp(0.52, 0.92, sprintBlend);
      const kneeAmp = THREE.MathUtils.lerp(0.68, 1.32, sprintBlend);
      const armAmp = THREE.MathUtils.lerp(0.45, 0.95, sprintBlend);
      const elbowRest = THREE.MathUtils.lerp(-0.38, -1.28, sprintBlend);

      const bob = Math.abs(Math.sin(p)) * THREE.MathUtils.lerp(0.032, 0.068, sprintBlend);
      this.pelvisGroup.position.y = 0.91 + bob;
      this.pelvisGroup.rotation.y = Math.sin(p) * THREE.MathUtils.lerp(0.06, 0.11, sprintBlend);
      this.pelvisGroup.rotation.z = Math.cos(p) * 0.032 + this.turnLean * 0.5;

      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(0.06, 0.29, sprintBlend);
      this.torsoGroup.rotation.y = -Math.sin(p) * THREE.MathUtils.lerp(0.08, 0.16, sprintBlend);
      this.torsoGroup.rotation.z = this.turnLean;

      const lSwing = Math.sin(p);
      const rSwing = Math.sin(p + Math.PI);

      this.leftHip.rotation.x = -lSwing * strideAmp;
      this.leftKnee.rotation.x = Math.max(0.06, -Math.cos(p) * kneeAmp + 0.18);
      this.leftAnkle.rotation.x = Math.cos(p) * 0.25;

      this.rightHip.rotation.x = -rSwing * strideAmp;
      this.rightKnee.rotation.x = Math.max(0.06, -Math.cos(p + Math.PI) * kneeAmp + 0.18);
      this.rightAnkle.rotation.x = Math.cos(p + Math.PI) * 0.25;

      this.leftShoulder.rotation.x = lSwing * armAmp;
      this.leftShoulder.rotation.z = 0.07;
      this.leftElbow.rotation.x = elbowRest - Math.max(0, -lSwing) * 0.32;

      this.rightShoulder.rotation.x = rSwing * armAmp;
      this.rightShoulder.rotation.z = -0.07;
      this.rightElbow.rotation.x = elbowRest - Math.max(0, -rSwing) * 0.32;

      this.headLookYaw = THREE.MathUtils.lerp(this.headLookYaw, desiredHeadYaw * 0.6, Math.min(1, dt * 6));
      this.headLookPitch = THREE.MathUtils.lerp(
        this.headLookPitch,
        -this.torsoGroup.rotation.x * 0.72 + Math.sin(p * 2) * 0.025,
        Math.min(1, dt * 10),
      );
      this.headGroup.rotation.y = this.headLookYaw - this.torsoGroup.rotation.y * 0.5;
      this.headGroup.rotation.x = this.headLookPitch;
      this.headGroup.rotation.z = -this.turnLean * 0.6;
    } else {
      const blend = Math.min(1, dt * 8);
      const breath = Math.sin(this.idleTime * 2.1);

      this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.92 + breath * 0.005, blend);
      this.pelvisGroup.rotation.y = THREE.MathUtils.lerp(this.pelvisGroup.rotation.y, 0.04, blend);
      this.pelvisGroup.rotation.z = THREE.MathUtils.lerp(this.pelvisGroup.rotation.z, 0.015, blend);

      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.015 + breath * 0.012, blend);
      this.torsoGroup.rotation.y = THREE.MathUtils.lerp(this.torsoGroup.rotation.y, -0.03, blend);
      this.torsoGroup.rotation.z = THREE.MathUtils.lerp(this.torsoGroup.rotation.z, 0, blend);

      this.leftHip.rotation.x = THREE.MathUtils.lerp(this.leftHip.rotation.x, -0.03, blend);
      this.leftKnee.rotation.x = THREE.MathUtils.lerp(this.leftKnee.rotation.x, 0.05, blend);
      this.leftAnkle.rotation.x = THREE.MathUtils.lerp(this.leftAnkle.rotation.x, 0, blend);

      this.rightHip.rotation.x = THREE.MathUtils.lerp(this.rightHip.rotation.x, 0.03, blend);
      this.rightKnee.rotation.x = THREE.MathUtils.lerp(this.rightKnee.rotation.x, 0.05, blend);
      this.rightAnkle.rotation.x = THREE.MathUtils.lerp(this.rightAnkle.rotation.x, 0, blend);

      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(this.leftShoulder.rotation.x, 0.04, blend);
      this.leftShoulder.rotation.z = THREE.MathUtils.lerp(this.leftShoulder.rotation.z, 0.07, blend);
      this.leftElbow.rotation.x = THREE.MathUtils.lerp(this.leftElbow.rotation.x, -0.22, blend);

      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(this.rightShoulder.rotation.x, -0.03, blend);
      this.rightShoulder.rotation.z = THREE.MathUtils.lerp(this.rightShoulder.rotation.z, -0.07, blend);
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(this.rightElbow.rotation.x, -0.22, blend);

      const idleScan = Math.sin(this.idleTime * 0.7) * 0.16;
      const idleNod = Math.sin(this.idleTime * 1.15) * 0.04;
      this.headLookYaw = THREE.MathUtils.lerp(this.headLookYaw, desiredHeadYaw * 0.55 + idleScan, Math.min(1, dt * 4));
      this.headLookPitch = THREE.MathUtils.lerp(this.headLookPitch, idleNod, Math.min(1, dt * 4));
      this.headGroup.rotation.y = this.headLookYaw;
      this.headGroup.rotation.x = this.headLookPitch;
      this.headGroup.rotation.z = 0;
    }

    // Overlay brisk right-arm slap swing or realistic human grenade throw
    if (this.throwTimer > 0) {
      const p = 1 - this.throwTimer / 0.42;
      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(-2.35, 0.75, Math.min(1, p * 1.4));
      this.rightShoulder.rotation.z = -0.22;
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(-1.25, -0.15, p);
      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(-0.65, 0.25, p);
      this.torsoGroup.rotation.y += (0.5 - p) * 0.65;
    } else if (this.isCookingGrenade) {
      this.rightShoulder.rotation.x = -2.25;
      this.rightShoulder.rotation.z = -0.25;
      this.rightElbow.rotation.x = -1.25;
      this.leftShoulder.rotation.x = -0.65;
      this.torsoGroup.rotation.y += 0.28;
    } else if (this.battleMode && !this.isSeated) {
      const recoilT = this.fireRecoilTimer > 0 ? this.fireRecoilTimer / 0.14 : 0;
      const kick = Math.sin(recoilT * Math.PI) * 0.28;
      const sway = Math.sin(this.idleTime * 2.4) * 0.014;
      this.torsoGroup.rotation.x -= kick * 0.28;
      this.torsoGroup.rotation.y -= 0.14;
      this.headGroup.rotation.x = -this.aimPitch * 0.55 - kick * 0.18;
      this.rightShoulder.rotation.x = -1.38 - this.aimPitch - kick + sway;
      this.rightShoulder.rotation.z = -0.14;
      this.rightElbow.rotation.x = -0.35 - kick * 0.75;
      this.leftShoulder.rotation.x = -1.18 - this.aimPitch * 0.85 - kick * 0.55 + sway;
      this.leftShoulder.rotation.z = 0.44;
      this.leftElbow.rotation.x = -0.95;
      this.battleWeapon.position.z = 0.12 - kick * 0.2;
      if (this.muzzleFlash) {
        this.muzzleFlash.visible = this.fireRecoilTimer > 0.07;
        this.muzzleFlash.scale.setScalar(0.85 + Math.random() * 0.75);
      }
    } else if (this.slapTimer > 0) {
      const p = 1 - this.slapTimer / 0.34;
      const swing = Math.sin(p * Math.PI);
      this.rightShoulder.rotation.x = -1.75 * swing;
      this.rightShoulder.rotation.z = -0.75 * swing + 0.35 * p;
      this.rightElbow.rotation.x = -0.35 * swing;
      this.torsoGroup.rotation.y += 0.45 * swing;
    }
  }

  private applyVehicleTransitionPose(dt: number): void {
    const t = this.transitionProgress;
    const duck = Math.sin(t * Math.PI);
    const blend = Math.min(1, dt * 16);

    // Blend towards exactly the same joint angles the seated pose holds, so
    // there is no visible pop when the transition hands over to driving.
    const seatBlend =
      this.transitionMode === 'entering'
        ? THREE.MathUtils.smoothstep(t, 0.3, 0.9)
        : 1 - THREE.MathUtils.smoothstep(t, 0.05, 0.55);

    // The head ducks under the roofline on the way in.
    const duckAmount = this.transitionMode === 'entering' ? duck : 0;

    this.pelvisGroup.position.y = THREE.MathUtils.lerp(
      this.pelvisGroup.position.y,
      THREE.MathUtils.lerp(0.92, 0.1, seatBlend),
      blend,
    );
    this.torsoGroup.rotation.x = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.x,
      0.11 * seatBlend + duckAmount * 0.28,
      blend,
    );
    this.torsoGroup.rotation.y = THREE.MathUtils.lerp(this.torsoGroup.rotation.y, 0, blend);
    this.headGroup.rotation.x = THREE.MathUtils.lerp(
      this.headGroup.rotation.x,
      -0.04 * seatBlend - duckAmount * 0.16,
      blend,
    );

    this.leftHip.rotation.x = THREE.MathUtils.lerp(
      this.leftHip.rotation.x,
      -1.5 * seatBlend - duckAmount * 0.2,
      blend,
    );
    this.leftKnee.rotation.x = THREE.MathUtils.lerp(
      this.leftKnee.rotation.x,
      1.5 * seatBlend + duckAmount * 0.3,
      blend,
    );
    this.rightHip.rotation.x = THREE.MathUtils.lerp(
      this.rightHip.rotation.x,
      -1.5 * seatBlend,
      blend,
    );
    this.rightKnee.rotation.x = THREE.MathUtils.lerp(
      this.rightKnee.rotation.x,
      1.5 * seatBlend,
      blend,
    );

    this.leftShoulder.rotation.x = THREE.MathUtils.lerp(
      this.leftShoulder.rotation.x,
      -1.18 * seatBlend - 0.1,
      blend,
    );
    this.leftElbow.rotation.x = THREE.MathUtils.lerp(
      this.leftElbow.rotation.x,
      -0.42 * seatBlend - 0.15,
      blend,
    );
    this.rightShoulder.rotation.x = THREE.MathUtils.lerp(
      this.rightShoulder.rotation.x,
      -1.18 * seatBlend - 0.1,
      blend,
    );
    this.rightElbow.rotation.x = THREE.MathUtils.lerp(
      this.rightElbow.rotation.x,
      -0.42 * seatBlend - 0.15,
      blend,
    );
  }

  /**
   * The driving pose.
   *
   * Emitted at the character's normal 1.0 scale — the seat anchor is placed at
   * the real cushion height, so the figure fits because the joints are bent
   * correctly, not because it has been shrunk.
   *
   * Hip height 0.10 puts the buttocks on the cushion; the thigh rotates to
   * roughly horizontal (-1.50 rad) and the shin drops back to vertical
   * (+1.50 rad), which leaves the feet about 0.33 m below the cushion — the
   * real relationship between a car seat and its floor.
   */
  private applySeatedPose(dt: number): void {
    const blend = Math.min(1, dt * 14);

    this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.05, blend);
    this.pelvisGroup.position.z = THREE.MathUtils.lerp(this.pelvisGroup.position.z, 0, blend);
    this.pelvisGroup.rotation.set(0, 0, 0);

    // A slight recline, as if resting against the backrest.
    this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.18, blend);
    this.torsoGroup.rotation.y = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.y,
      this.steerInput * 0.1,
      blend,
    );
    this.torsoGroup.rotation.z = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.z,
      -this.steerInput * 0.07,
      blend,
    );
    this.headGroup.rotation.y = THREE.MathUtils.lerp(
      this.headGroup.rotation.y,
      this.steerInput * 0.26,
      blend,
    );
    this.headGroup.rotation.x = THREE.MathUtils.lerp(this.headGroup.rotation.x, -0.04, blend);
    this.headGroup.rotation.z = THREE.MathUtils.lerp(this.headGroup.rotation.z, 0, blend);

    // Legs: thigh forward to roughly horizontal, shin back down to vertical.
    this.leftHip.rotation.x = -1.5;
    this.leftHip.rotation.z = 0.1;
    this.leftKnee.rotation.x = 1.5;
    this.leftAnkle.rotation.x = 0.12;

    this.rightHip.rotation.x = -1.5;
    this.rightHip.rotation.z = -0.1;
    this.rightKnee.rotation.x = 1.5;
    this.rightAnkle.rotation.x = 0.12;

    // Arms reach forward and down onto the wheel, and move with the steering.
    const reach = -1.18;
    this.leftShoulder.rotation.x = reach - this.steerInput * 0.16;
    this.leftShoulder.rotation.z = 0.16;
    this.leftElbow.rotation.x = -0.42 + Math.max(0, this.steerInput) * 0.24;

    this.rightShoulder.rotation.x = reach + this.steerInput * 0.16;
    this.rightShoulder.rotation.z = -0.16;
    this.rightElbow.rotation.x = -0.42 + Math.max(0, -this.steerInput) * 0.24;
  }

  public playAnimation(name: string, dt: number): void {
    if (this.isSeated) {
      this.applySeatedPose(dt);
      return;
    }
    if (name === 'Crouch') {
      this.speed = 1.4;
      this.isSprinting = false;
      this.isCrouching = true;
    } else if (name === 'Run') {
      this.speed = 6.5;
      this.isSprinting = true;
      this.isCrouching = false;
    } else if (name === 'Walk') {
      this.speed = 2.6;
      this.isSprinting = false;
      this.isCrouching = false;
    } else {
      this.speed = 0;
      this.isSprinting = false;
      this.isCrouching = false;
    }
    this.updateHumanAnimation(dt, this.yaw + Math.PI);
    const crouchScale = this.isCrouching ? 0.72 : 1;
    this.rootVisual.scale.y = THREE.MathUtils.lerp(this.rootVisual.scale.y, crouchScale, Math.min(1, dt * 12));
    this.rootVisual.position.y = THREE.MathUtils.lerp(this.rootVisual.position.y, this.isCrouching ? 0.08 : 0, Math.min(1, dt * 12));
  }
}
