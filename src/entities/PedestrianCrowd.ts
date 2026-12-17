import * as THREE from 'three';

type OutfitStyle = 'kurta' | 'saree' | 'casual';

interface PatrolSpec {
  start: [number, number, number];
  end: [number, number, number];
  style: OutfitStyle;
  topColor: number;
  bottomColor: number;
  accentColor: number;
  skinColor: number;
  speed: number;
  initialProgress: number;
}

interface PedestrianAgent {
  root: THREE.Group;
  bodyBob: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  start: THREE.Vector3;
  end: THREE.Vector3;
  segmentLength: number;
  dirX: number;
  dirZ: number;
  perpX: number;
  perpZ: number;
  progress: number;
  direction: 1 | -1;
  baseSpeed: number;
  walkPhase: number;
  currentYaw: number;
  reactTimer: number;
  sideOffset: number;
  targetSideOffset: number;
  deadTimer: number;
  velX: number;
  velY: number;
  velZ: number;
  fallTilt: number;
}

const PATROL_SPECS: readonly PatrolSpec[] = [
  // Sidewalk along z = 22.5
  {
    start: [-14, 0, 22.5],
    end: [-3, 0, 22.5],
    style: 'kurta',
    topColor: 0xf4a261, // marigold
    bottomColor: 0xf6f1e7, // ivory churidar
    accentColor: 0xc1121f,
    skinColor: 0xa97450,
    speed: 1.35,
    initialProgress: 0.2,
  },
  {
    start: [4, 0, 22.5],
    end: [16, 0, 22.5],
    style: 'saree',
    topColor: 0xd90479, // rani pink
    bottomColor: 0xb50763,
    accentColor: 0xffc300, // gold pallu
    skinColor: 0x9b6644,
    speed: 1.25,
    initialProgress: 0.7,
  },
  // Sidewalk along z = 5.5
  {
    start: [-15, 0, 5.5],
    end: [-5, 0, 5.5],
    style: 'casual',
    topColor: 0x2a9d8f, // teal shirt
    bottomColor: 0x264653, // denim
    accentColor: 0xe9c46a,
    skinColor: 0xb8815b,
    speed: 1.45,
    initialProgress: 0.45,
  },
  {
    start: [5, 0, 5.5],
    end: [15, 0, 5.5],
    style: 'kurta',
    topColor: 0x1d4ed8, // royal blue kurta
    bottomColor: 0xf5efe6,
    accentColor: 0xfbbf24,
    skinColor: 0x8d5b3c,
    speed: 1.3,
    initialProgress: 0.15,
  },
  // Sidewalk along x = -9
  {
    start: [-9, 0, 7],
    end: [-9, 0, 20],
    style: 'saree',
    topColor: 0x0f766e, // peacock teal
    bottomColor: 0x115e59,
    accentColor: 0xf59e0b,
    skinColor: 0xa97450,
    speed: 1.2,
    initialProgress: 0.5,
  },
  {
    start: [-9, 0, -14],
    end: [-9, 0, -3],
    style: 'casual',
    topColor: 0xe76f51, // coral shirt
    bottomColor: 0x1e293b, // dark jeans
    accentColor: 0xf8fafc,
    skinColor: 0x9b6644,
    speed: 1.5,
    initialProgress: 0.8,
  },
  // Sidewalk along x = 9
  {
    start: [9, 0, 7],
    end: [9, 0, 20],
    style: 'kurta',
    topColor: 0xfaf5e8, // cream kurta
    bottomColor: 0xe2d9c8,
    accentColor: 0xb91c1c, // crimson stole
    skinColor: 0x8d5b3c,
    speed: 1.32,
    initialProgress: 0.3,
  },
  {
    start: [9, 0, -14],
    end: [9, 0, -3],
    style: 'saree',
    topColor: 0xeab308, // turmeric yellow
    bottomColor: 0xca8a04,
    accentColor: 0x991b1b,
    skinColor: 0xb8815b,
    speed: 1.24,
    initialProgress: 0.6,
  },
  // Ram Mandir plaza approach (south of the temple)
  {
    start: [-12, 0, 26],
    end: [0, 0, 26],
    style: 'saree',
    topColor: 0xb91c1c, // sindoor red
    bottomColor: 0x991b1b,
    accentColor: 0xfde047,
    skinColor: 0xa97450,
    speed: 1.22,
    initialProgress: 0.35,
  },
  {
    start: [2, 0, -25],
    end: [13, 0, -25],
    style: 'kurta',
    topColor: 0x15803d, // emerald green
    bottomColor: 0xfaf5e8,
    accentColor: 0xfbbf24,
    skinColor: 0x9b6644,
    speed: 1.38,
    initialProgress: 0.65,
  },
  {
    start: [-8, 0, -32],
    end: [-8, 0, -21],
    style: 'casual',
    topColor: 0xf59e0b, // mustard polo
    bottomColor: 0x334155,
    accentColor: 0xffffff,
    skinColor: 0xb8815b,
    speed: 1.42,
    initialProgress: 0.1,
  },
  {
    start: [7, 0, -34],
    end: [7, 0, -23],
    style: 'saree',
    topColor: 0x7e22ce, // jamun purple
    bottomColor: 0x6b21a8,
    accentColor: 0xf472b6,
    skinColor: 0x8d5b3c,
    speed: 1.28,
    initialProgress: 0.85,
  },
];

function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** A vehicle's footprint, used to test for pedestrian collisions. */
export interface VehicleProbe {
  pos: THREE.Vector3;
  yaw: number;
  halfWidth: number;
  halfLength: number;
  /** Signed forward speed, m/s. */
  speed: number;
  /** Vehicle mass in kg, which sets how much a body slows it. */
  mass: number;
  /** Filled in by `checkVehicleHits`: speed this vehicle should lose. */
  speedLoss: number;
}

/**
 * Lightweight, 60-FPS friendly crowd of 12 Indian pedestrians patrolling
 * city sidewalks and the Taj Mahal plaza, reacting to nearby vehicles and horns.
 */
export class PedestrianCrowd {
  public readonly group = new THREE.Group();

  private readonly agents: PedestrianAgent[] = [];
  private readonly materialCache = new Map<number, THREE.MeshStandardMaterial>();

  // Shared low-poly smooth geometries (zero BoxGeometry)
  private readonly headGeo = new THREE.SphereGeometry(0.135, 10, 8);
  private readonly hairGeo = new THREE.SphereGeometry(0.14, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.62);
  private readonly bunGeo = new THREE.SphereGeometry(0.065, 8, 6);
  private readonly torsoGeo = new THREE.CapsuleGeometry(0.135, 0.34, 4, 8);
  private readonly kurtaSkirtGeo = new THREE.CylinderGeometry(0.145, 0.19, 0.32, 10);
  private readonly sareeSkirtGeo = new THREE.CylinderGeometry(0.14, 0.21, 0.68, 10);
  private readonly sashGeo = new THREE.CylinderGeometry(0.15, 0.155, 0.12, 10, 1, true);
  private readonly armGeo = new THREE.CapsuleGeometry(0.045, 0.25, 3, 6);
  private readonly legGeo = new THREE.CapsuleGeometry(0.055, 0.3, 3, 6);
  private readonly shoeGeo = new THREE.SphereGeometry(0.065, 8, 6);

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpToPed = new THREE.Vector3();

  constructor() {
    this.group.name = 'PedestrianCrowd';

    for (const spec of PATROL_SPECS) {
      const agent = this.createPedestrian(spec);
      this.agents.push(agent);
      this.group.add(agent.root);
    }
  }

  private getMaterial(color: number, roughness = 0.78): THREE.MeshStandardMaterial {
    const key = color * 100 + Math.round(roughness * 10);
    let mat = this.materialCache.get(key);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness: 0.05,
      });
      this.materialCache.set(key, mat);
    }
    return mat;
  }

  private createPedestrian(spec: PatrolSpec): PedestrianAgent {
    const root = new THREE.Group();
    const bodyBob = new THREE.Group();
    root.add(bodyBob);

    const skinMat = this.getMaterial(spec.skinColor, 0.72);
    const hairMat = this.getMaterial(0x1f1a17, 0.85);
    const topMat = this.getMaterial(spec.topColor, 0.8);
    const bottomMat = this.getMaterial(spec.bottomColor, 0.84);
    const accentMat = this.getMaterial(spec.accentColor, 0.7);
    const shoeMat = this.getMaterial(0x2b2118, 0.88);

    // Torso
    const torso = new THREE.Mesh(this.torsoGeo, topMat);
    torso.position.y = 1.08;
    torso.castShadow = true;
    bodyBob.add(torso);

    // Outfit-specific lower garment & Indian drape/accent
    if (spec.style === 'kurta') {
      const kurtaLower = new THREE.Mesh(this.kurtaSkirtGeo, topMat);
      kurtaLower.position.y = 0.78;
      kurtaLower.castShadow = true;
      bodyBob.add(kurtaLower);

      const stole = new THREE.Mesh(this.sashGeo, accentMat);
      stole.position.y = 1.18;
      stole.rotation.z = 0.35;
      bodyBob.add(stole);
    } else if (spec.style === 'saree') {
      const sareeLower = new THREE.Mesh(this.sareeSkirtGeo, bottomMat);
      sareeLower.position.y = 0.54;
      sareeLower.castShadow = true;
      bodyBob.add(sareeLower);

      const pallu = new THREE.Mesh(this.sashGeo, accentMat);
      pallu.position.y = 1.12;
      pallu.rotation.z = -0.45;
      bodyBob.add(pallu);
    } else {
      // Casual belt/collar accent
      const belt = new THREE.Mesh(this.sashGeo, accentMat);
      belt.position.y = 0.85;
      belt.scale.set(0.95, 0.45, 0.95);
      bodyBob.add(belt);
    }

    // Head & Hair
    const head = new THREE.Mesh(this.headGeo, skinMat);
    head.position.y = 1.5;
    head.castShadow = true;
    bodyBob.add(head);

    const hair = new THREE.Mesh(this.hairGeo, hairMat);
    hair.position.y = 1.515;
    hair.rotation.x = -0.15;
    bodyBob.add(hair);

    if (spec.style === 'saree') {
      const bun = new THREE.Mesh(this.bunGeo, hairMat);
      bun.position.set(0, 1.5, -0.14);
      bodyBob.add(bun);
    }

    // Arms (pivoted at shoulders)
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.185, 1.26, 0);
    const leftArm = new THREE.Mesh(this.armGeo, spec.style === 'casual' ? skinMat : topMat);
    leftArm.position.y = -0.17;
    leftArm.castShadow = true;
    leftArmPivot.add(leftArm);
    bodyBob.add(leftArmPivot);

    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.185, 1.26, 0);
    const rightArm = new THREE.Mesh(this.armGeo, spec.style === 'casual' ? skinMat : topMat);
    rightArm.position.y = -0.17;
    rightArm.castShadow = true;
    rightArmPivot.add(rightArm);
    bodyBob.add(rightArmPivot);

    // Legs (pivoted at hips)
    const legMat = spec.style === 'saree' ? bottomMat : bottomMat;
    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-0.085, 0.78, 0);
    const leftLeg = new THREE.Mesh(this.legGeo, legMat);
    leftLeg.position.y = -0.26;
    leftLeg.castShadow = true;
    leftLegPivot.add(leftLeg);

    const leftShoe = new THREE.Mesh(this.shoeGeo, shoeMat);
    leftShoe.position.set(0, -0.5, 0.03);
    leftShoe.scale.set(0.9, 0.65, 1.35);
    leftLegPivot.add(leftShoe);
    root.add(leftLegPivot);

    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(0.085, 0.78, 0);
    const rightLeg = new THREE.Mesh(this.legGeo, legMat);
    rightLeg.position.y = -0.26;
    rightLeg.castShadow = true;
    rightLegPivot.add(rightLeg);

    const rightShoe = new THREE.Mesh(this.shoeGeo, shoeMat);
    rightShoe.position.set(0, -0.5, 0.03);
    rightShoe.scale.set(0.9, 0.65, 1.35);
    rightLegPivot.add(rightShoe);
    root.add(rightLegPivot);

    // Patrol geometry
    const start = new THREE.Vector3(...spec.start);
    const end = new THREE.Vector3(...spec.end);
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const segmentLength = Math.max(0.01, Math.hypot(dx, dz));
    const dirX = dx / segmentLength;
    const dirZ = dz / segmentLength;
    // Perpendicular unit vector in XZ plane
    const perpX = -dirZ;
    const perpZ = dirX;

    const initialYaw = Math.atan2(dirX, dirZ);
    root.position.lerpVectors(start, end, spec.initialProgress);
    root.position.y = 0.06;
    root.rotation.y = initialYaw;

    return {
      root,
      bodyBob,
      leftArmPivot,
      rightArmPivot,
      leftLegPivot,
      rightLegPivot,
      start,
      end,
      segmentLength,
      dirX,
      dirZ,
      perpX,
      perpZ,
      progress: spec.initialProgress,
      direction: 1,
      baseSpeed: spec.speed,
      walkPhase: spec.initialProgress * Math.PI * 4,
      currentYaw: initialYaw,
      reactTimer: 0,
      sideOffset: 0,
      targetSideOffset: 0,
      deadTimer: 0,
      velX: 0,
      velY: 0,
      velZ: 0,
      fallTilt: 0,
    };
  }

  /**
   * Slaps the nearest pedestrian in close front range (`1.65m`) and knocks them down.
   */
  public slapNearest(
    playerPos: THREE.Vector3,
    forwardDir: THREE.Vector3,
    outHitPos?: THREE.Vector3,
    range = 1.65,
  ): boolean {
    let best: PedestrianAgent | null = null;
    let bestDistSq = range * range;

    for (const agent of this.agents) {
      if (agent.deadTimer > 0) continue;
      const dx = agent.root.position.x - playerPos.x;
      const dz = agent.root.position.z - playerPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > bestDistSq) continue;
      const dot = dx * forwardDir.x + dz * forwardDir.z;
      if (distSq > 0.35 && dot < 0.25) continue;
      bestDistSq = distSq;
      best = agent;
    }

    if (!best) return false;

    if (outHitPos) {
      outHitPos.set(best.root.position.x, best.root.position.y + 1.35, best.root.position.z);
    }

    const dx = best.root.position.x - playerPos.x;
    const dz = best.root.position.z - playerPos.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = dx / len;
    const nz = dz / len;

    best.deadTimer = 6.0;
    best.fallTilt = 0;
    best.velX = nx * 9.5;
    best.velZ = nz * 9.5;
    best.velY = 8.8;
    return true;
  }

  /**
   * Test every pedestrian against the real footprint of every vehicle.
   *
   * The previous test used a circle around the vehicle's centre, which misses
   * anyone standing at the nose or tail of a long vehicle — so a car drove
   * straight through pedestrians it had not "hit". This uses the vehicle's
   * oriented bounding box, rotated by its yaw, grown by the pedestrian's
   * radius.
   *
   * Returns the number of people hit and, for each vehicle, the speed it
   * should lose as a result (`speedLoss`, parallel to the input array). Hitting
   * a 70 kg body barely checks a two-tonne car but noticeably slews a
   * 380 kg auto-rickshaw, which is the correct behaviour.
   */
  public checkVehicleHits(vehicles: VehicleProbe[]): number {
    for (const v of vehicles) v.speedLoss = 0;

    let hits = 0;
    const PED_RADIUS = 0.32;

    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];
      if (agent.deadTimer > 0) continue;

      for (const v of vehicles) {
        if (Math.abs(v.speed) < 3.0) continue;
        // Skip airborne aircraft flying above pedestrians
        if (Math.abs(v.pos.y - agent.root.position.y) > 2.6) continue;

        const dx = agent.root.position.x - v.pos.x;
        const dz = agent.root.position.z - v.pos.z;

        // Into vehicle-local space: cos/sin of yaw gives the inverse rotation.
        const cos = Math.cos(v.yaw);
        const sin = Math.sin(v.yaw);
        const localX = cos * dx - sin * dz;
        const localZ = sin * dx + cos * dz;

        const reachX = v.halfWidth + PED_RADIUS;
        const reachZ = v.halfLength + PED_RADIUS;
        if (Math.abs(localX) > reachX || Math.abs(localZ) > reachZ) continue;

        // Launch away from the car, biased along its heading.
        const fwdX = Math.sin(v.yaw);
        const fwdZ = Math.cos(v.yaw);
        const dist = Math.max(0.2, Math.hypot(dx, dz));
        const pushX = dx / dist;
        const pushZ = dz / dist;
        const speed = Math.abs(v.speed);

        const launchSpeed = Math.min(16, speed * 0.55 + 3.2);
        agent.deadTimer = 8.0;
        agent.velX = (pushX * 0.55 + fwdX * 0.45) * launchSpeed;
        agent.velZ = (pushZ * 0.55 + fwdZ * 0.45) * launchSpeed;
        agent.velY = Math.min(8.5, 3.2 + speed * 0.2);
        agent.fallTilt = 0;
        hits++;

        // Momentum cost: a body is a small fraction of the vehicle's mass.
        v.speedLoss = Math.max(v.speedLoss, Math.min(1.4, 55 / Math.max(300, v.mass)));
        break;
      }
    }
    return hits;
  }

  public update(dt: number, playerPos: THREE.Vector3, hornActive: boolean): void {
    const clampedDt = Math.min(dt, 0.05);
    if (clampedDt <= 0) return;

    const hornRadiusSq = 18 * 18;
    const closeRadiusSq = 4 * 4;

    for (let i = 0; i < this.agents.length; i++) {
      const agent = this.agents[i];

      // Handle knocked-down / dead pedestrian flying & resting flat
      if (agent.deadTimer > 0) {
        agent.deadTimer = Math.max(0, agent.deadTimer - clampedDt);
        if (agent.root.position.y > 0.14 || agent.velY > 0) {
          agent.velY -= 19.6 * clampedDt;
          agent.root.position.x += agent.velX * clampedDt;
          agent.root.position.y += agent.velY * clampedDt;
          agent.root.position.z += agent.velZ * clampedDt;
          // Tumble smoothly while launched through the air
          agent.root.rotation.x += clampedDt * 5.2;
          agent.root.rotation.z += clampedDt * 2.8;
          if (agent.root.position.y <= 0.14) {
            agent.root.position.y = 0.14;
            agent.velX = 0;
            agent.velY = 0;
            agent.velZ = 0;
            agent.fallTilt = Math.PI / 2;
            agent.root.rotation.set(Math.PI / 2, agent.root.rotation.y, 0);
          }
        } else {
          agent.fallTilt = Math.min(Math.PI / 2, agent.fallTilt + clampedDt * 6.5);
          agent.root.rotation.x = agent.fallTilt;
          agent.root.rotation.z = THREE.MathUtils.lerp(agent.root.rotation.z, 0, Math.min(1, clampedDt * 8));
        }
        if (agent.deadTimer === 0) {
          // Respawn cleanly at start of patrol
          agent.root.rotation.set(0, 0, 0);
          agent.progress = 0.1;
          agent.sideOffset = 0;
          agent.targetSideOffset = 0;
        }
        continue;
      }

      // Compute current world position along segment
      this.tmpPos.lerpVectors(agent.start, agent.end, agent.progress);
      this.tmpPos.x += agent.perpX * agent.sideOffset;
      this.tmpPos.z += agent.perpZ * agent.sideOffset;

      this.tmpToPed.set(this.tmpPos.x - playerPos.x, 0, this.tmpPos.z - playerPos.z);
      const distSq = this.tmpToPed.lengthSq();

      const triggered = distSq <= closeRadiusSq || (hornActive && distSq <= hornRadiusSq);
      if (triggered) {
        agent.reactTimer = 1.4;
        // Step aside perpendicular to patrol path, away from playerPos
        const sideDot = this.tmpToPed.x * agent.perpX + this.tmpToPed.z * agent.perpZ;
        agent.targetSideOffset = sideDot >= 0 ? 1.15 : -1.15;
      } else if (agent.reactTimer > 0) {
        agent.reactTimer = Math.max(0, agent.reactTimer - clampedDt);
        if (agent.reactTimer === 0) {
          agent.targetSideOffset = 0;
        }
      }

      // Smoothly interpolate lateral step-aside offset
      const offsetLerp = 1 - Math.exp(-6.5 * clampedDt);
      agent.sideOffset += (agent.targetSideOffset - agent.sideOffset) * offsetLerp;

      // Speed boost while reacting (jogging briefly faster)
      const isReacting = agent.reactTimer > 0;
      const speedMultiplier = isReacting ? 1.85 : 1.0;
      const currentSpeed = agent.baseSpeed * speedMultiplier;

      // Advance along patrol segment
      agent.progress += (agent.direction * currentSpeed * clampedDt) / agent.segmentLength;
      if (agent.progress >= 1) {
        agent.progress = 1;
        agent.direction = -1;
      } else if (agent.progress <= 0) {
        agent.progress = 0;
        agent.direction = 1;
      }

      // Update world position
      agent.root.position.lerpVectors(agent.start, agent.end, agent.progress);
      agent.root.position.x += agent.perpX * agent.sideOffset;
      agent.root.position.z += agent.perpZ * agent.sideOffset;
      agent.root.position.y = 0.06;

      // Smoothly turn toward movement direction
      const targetDirX = agent.dirX * agent.direction;
      const targetDirZ = agent.dirZ * agent.direction;
      const targetYaw = Math.atan2(targetDirX, targetDirZ);
      const yawDiff = wrapAngle(targetYaw - agent.currentYaw);
      const turnLerp = 1 - Math.exp(-8.5 * clampedDt);
      agent.currentYaw = wrapAngle(agent.currentYaw + yawDiff * turnLerp);
      agent.root.rotation.y = agent.currentYaw;

      // Natural arm and leg swing + subtle bob
      const swingFreq = isReacting ? 11.5 : 7.2;
      const swingAmp = isReacting ? 0.68 : 0.44;
      agent.walkPhase += swingFreq * clampedDt;

      const swing = Math.sin(agent.walkPhase) * swingAmp;
      agent.leftLegPivot.rotation.x = swing;
      agent.rightLegPivot.rotation.x = -swing;
      agent.leftArmPivot.rotation.x = -swing * 0.85;
      agent.rightArmPivot.rotation.x = swing * 0.85;

      agent.bodyBob.position.y = Math.abs(Math.sin(agent.walkPhase)) * (isReacting ? 0.045 : 0.025);
    }
  }
}
