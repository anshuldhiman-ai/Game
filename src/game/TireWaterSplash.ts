import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';

const MAX_DROPS = 240;
const MAX_RIPPLES = 36;

interface Drop {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  baseScale: number;
}

interface Ripple {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
  maxScale: number;
}

/**
 * Real-life physics-based tire water splash & rooster-tail spray system.
 * Uses two pre-allocated InstancedMeshes (droplets + surface ripples) so
 * even high-speed splashing across all 4/6 wheels adds only 2 draw calls
 * and zero per-frame allocations.
 */
export class TireWaterSplash {
  public readonly group = new THREE.Group();

  private readonly drops: Drop[] = [];
  private readonly ripples: Ripple[] = [];
  private dropCursor = 0;
  private rippleCursor = 0;
  private spawnAccum = 0;
  private rippleAccum = 0;

  private readonly dropMesh: THREE.InstancedMesh;
  private readonly rippleMesh: THREE.InstancedMesh;

  private readonly bodyPos = new THREE.Vector3();
  private readonly bodyQuat = new THREE.Quaternion();
  private readonly fwd = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly wheelLocal = new THREE.Vector3();
  private readonly wheelWorld = new THREE.Vector3();
  private readonly dummy = new THREE.Object3D();

  constructor() {
    const dropGeo = new THREE.IcosahedronGeometry(1, 0);
    const dropMat = new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    this.dropMesh = new THREE.InstancedMesh(dropGeo, dropMat, MAX_DROPS);
    this.dropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dropMesh.frustumCulled = false;
    this.dropMesh.count = 0;

    const rippleGeo = new THREE.RingGeometry(0.68, 1.0, 16);
    rippleGeo.rotateX(-Math.PI / 2);
    const rippleMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.rippleMesh = new THREE.InstancedMesh(rippleGeo, rippleMat, MAX_RIPPLES);
    this.rippleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rippleMesh.frustumCulled = false;
    this.rippleMesh.count = 0;

    this.group.add(this.dropMesh, this.rippleMesh);
    this.group.renderOrder = 2;

    for (let i = 0; i < MAX_DROPS; i++) {
      this.drops.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.5,
        baseScale: 0.08,
      });
    }
    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.ripples.push({
        active: false,
        x: 0,
        y: 0.055,
        z: 0,
        age: 0,
        life: 0.5,
        maxScale: 1.0,
      });
    }
  }

  /**
   * Returns standing water factor [0..1] at world (x, z):
   * - Marine Drive waterfront edge
   * - Taj Mahal Reflecting Pool
   * - Puddled Cobblestone Motor Plaza (deterministic standing puddles)
   * - Monsoon-soaked roads/surfaces everywhere when raining
   */
  private waterFactorAt(x: number, z: number, monsoonWetness: number): number {
    // Marine Drive / Yamuna Waterfront shallow shoreline
    if (x < -215 && z >= -260 && z <= 260) {
      return 1.0;
    }
    // Taj Mahal Reflecting Pool
    if (x >= -3.1 && x <= 3.1 && z >= -45.2 && z <= -19.2) {
      return 0.9;
    }
    // Puddled Cobblestone Motor Plaza (x = 202..354, z = -20..180), excluding z = 6..22 asphalt road
    let plazaPuddle = 0;
    if (x >= 202 && x <= 354 && z >= -20 && z <= 180 && (z < 6 || z > 22)) {
      // Smooth deterministic puddle patches across the cobblestone surface
      const wave =
        Math.sin(x * 0.24) * Math.cos(z * 0.21) +
        0.55 * Math.sin(x * 0.53 + z * 0.37) +
        0.35 * Math.cos(x * 0.13 - z * 0.44);
      if (wave > 0.25) {
        plazaPuddle = Math.min(1, 0.45 + (wave - 0.25) * 0.55);
      } else {
        // Damp cobblestone sheen even between main puddles
        plazaPuddle = 0.22;
      }
    }
    const rainFactor = monsoonWetness > 0.1 ? monsoonWetness * 0.88 : 0;
    return Math.max(plazaPuddle, rainFactor);
  }

  private spawnDrop(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    baseScale: number,
  ): void {
    const d = this.drops[this.dropCursor];
    this.dropCursor = (this.dropCursor + 1) % MAX_DROPS;
    d.active = true;
    d.x = x;
    d.y = y;
    d.z = z;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.age = 0;
    d.life = life;
    d.baseScale = baseScale;
  }

  private spawnRipple(x: number, y: number, z: number, maxScale: number): void {
    const r = this.ripples[this.rippleCursor];
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
    r.active = true;
    r.x = x;
    r.y = y;
    r.z = z;
    r.age = 0;
    r.life = 0.45 + Math.random() * 0.25;
    r.maxScale = maxScale;
  }

  public update(dt: number, vehicle: Vehicle | null, monsoonWetness: number): void {
    // 1. Emit new water splashes from each wheel in contact with water/puddles
    if (vehicle && !vehicle.isAirborne) {
      const speed = vehicle.speed;
      const fwdSpeed = vehicle.physics.forwardSpeed;
      const latSpeed = Math.abs(vehicle.physics.lateralSpeed);
      if (speed > 1.1) {
        const t = vehicle.physics.body.translation();
        const r = vehicle.physics.body.rotation();
        this.bodyPos.set(t.x, t.y, t.z);
        this.bodyQuat.set(r.x, r.y, r.z, r.w);

        this.fwd.set(0, 0, 1).applyQuaternion(this.bodyQuat);
        this.right.set(1, 0, 0).applyQuaternion(this.bodyQuat);
        const dirSign = fwdSpeed >= -0.2 ? 1 : -1;

        const wheels = vehicle.definition.spec.wheels;
        const speedNorm = Math.min(1.6, speed / 18);

        this.spawnAccum += dt * (18 + speed * 2.8 + latSpeed * 1.4);
        const emitBatch = Math.floor(this.spawnAccum);
        this.spawnAccum -= emitBatch;

        this.rippleAccum += dt * (4 + speed * 0.7);
        const emitRipple = this.rippleAccum >= 1;
        if (emitRipple) this.rippleAccum -= 1;

        if (emitBatch > 0 || emitRipple) {
          for (let i = 0; i < wheels.length; i++) {
            const w = wheels[i];
            const state = vehicle.physics.wheelVisual(i);
            if (!state.contact) continue;

            this.wheelLocal
              .set(w.mount[0], w.mount[1] - state.suspension - w.radius + 0.04, w.mount[2])
              .applyQuaternion(this.bodyQuat);
            this.wheelWorld.copy(this.bodyPos).add(this.wheelLocal);

            const water = this.waterFactorAt(
              this.wheelWorld.x,
              this.wheelWorld.z,
              monsoonWetness,
            );
            if (water <= 0.12) continue;

            const sideSign = w.mount[0] >= 0 ? 1 : -1;
            const intensity = water * (0.4 + speedNorm * 0.85);

            if (emitRipple && water >= 0.35 && i < 2) {
              this.spawnRipple(
                this.wheelWorld.x,
                Math.max(0.055, this.wheelWorld.y + 0.015),
                this.wheelWorld.z,
                0.55 + speedNorm * 0.65,
              );
            }

            // Distribute emission across wheels
            const count = Math.max(1, Math.round(emitBatch * water));
            for (let k = 0; k < count; k++) {
              const isRoosterTail = (k & 1) === 0;
              if (isRoosterTail) {
                // Centrifugal rooster-tail spray flung backward & upward off spinning tread
                const backV = -(1.1 + speed * 0.34) * dirSign * (0.75 + Math.random() * 0.5);
                const upV = (1.1 + speed * 0.24) * intensity * (0.65 + Math.random() * 0.7);
                const latV = (Math.random() - 0.5) * (1.2 + latSpeed * 0.3);
                this.spawnDrop(
                  this.wheelWorld.x - this.fwd.x * dirSign * w.radius * 0.55,
                  Math.max(0.06, this.wheelWorld.y + 0.05),
                  this.wheelWorld.z - this.fwd.z * dirSign * w.radius * 0.55,
                  this.fwd.x * backV + this.right.x * latV,
                  upV,
                  this.fwd.z * backV + this.right.z * latV,
                  0.32 + Math.random() * 0.28,
                  0.065 + Math.random() * 0.065 * intensity,
                );
              } else {
                // Bow-wave lateral displacement splash squeezed sideways out of tire contact
                const latV =
                  sideSign * (1.2 + speed * 0.25 + latSpeed * 0.22) * intensity * (0.7 + Math.random() * 0.6);
                const fwdV = fwdSpeed * 0.22 + (Math.random() - 0.5) * 0.9;
                const upV = (1.35 + speed * 0.17) * intensity * (0.6 + Math.random() * 0.65);
                this.spawnDrop(
                  this.wheelWorld.x + this.right.x * sideSign * 0.12,
                  Math.max(0.05, this.wheelWorld.y + 0.02),
                  this.wheelWorld.z + this.right.z * sideSign * 0.12,
                  this.right.x * latV + this.fwd.x * fwdV,
                  upV,
                  this.right.z * latV + this.fwd.z * fwdV,
                  0.26 + Math.random() * 0.24,
                  0.055 + Math.random() * 0.055 * intensity,
                );
              }
            }
          }
        }
      }
    }

    // 2. Step ballistic droplets (gravity + aerodynamic drag + mist expansion)
    const drag = Math.max(0, 1 - 1.45 * dt);
    let activeDrops = 0;
    for (let i = 0; i < MAX_DROPS; i++) {
      const d = this.drops[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.life || d.y < 0.02) {
        d.active = false;
        continue;
      }
      d.vy -= 9.81 * dt;
      d.vx *= drag;
      d.vy *= drag;
      d.vz *= drag;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;

      const tNorm = d.age / d.life;
      // Droplets atomize slightly in air then shrink cleanly at end of life
      const s = d.baseScale * (1 + tNorm * 1.35) * (1 - tNorm * tNorm * 0.65);
      this.dummy.position.set(d.x, d.y, d.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(s, s * 0.85, s);
      this.dummy.updateMatrix();
      this.dropMesh.setMatrixAt(activeDrops++, this.dummy.matrix);
    }
    this.dropMesh.count = activeDrops;
    if (activeDrops > 0) {
      this.dropMesh.instanceMatrix.needsUpdate = true;
    }

    // 3. Step expanding surface ripples
    let activeRipples = 0;
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const rp = this.ripples[i];
      if (!rp.active) continue;
      rp.age += dt;
      if (rp.age >= rp.life) {
        rp.active = false;
        continue;
      }
      const p = rp.age / rp.life;
      const s = 0.2 + rp.maxScale * p;
      this.dummy.position.set(rp.x, rp.y, rp.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(s, 1, s);
      this.dummy.updateMatrix();
      this.rippleMesh.setMatrixAt(activeRipples++, this.dummy.matrix);
    }
    this.rippleMesh.count = activeRipples;
    if (activeRipples > 0) {
      this.rippleMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.dropMesh.geometry.dispose();
    (this.dropMesh.material as THREE.Material).dispose();
    this.rippleMesh.geometry.dispose();
    (this.rippleMesh.material as THREE.Material).dispose();
  }
}
