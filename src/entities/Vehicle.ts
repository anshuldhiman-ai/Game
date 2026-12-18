import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import {
  RapierVehicle,
  type VehicleControls,
  type VehiclePerformanceTuning,
  type VehicleSpec,
} from '../physics/VehiclePhysics';
import type { InputState } from '../types';
import { buildVehicleVisual, type VehicleVisual } from './vehicle/VehicleBuilders';

const _wheelSteerQ = new THREE.Quaternion();
const _wheelSpinQ = new THREE.Quaternion();
const _midLodBoxGeometry = new THREE.BoxGeometry(1, 1, 1);
const _midLodWheelGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
const _midLodGlassMaterial = new THREE.MeshStandardMaterial({
  color: 0x263746,
  roughness: 0.28,
  metalness: 0.16,
});
const _midLodTireMaterial = new THREE.MeshStandardMaterial({
  color: 0x17191c,
  roughness: 0.84,
});

export interface VehicleDefinition {
  id: string;
  name: string;
  /** Shown in the "press E to drive" prompt. */
  prompt: string;
  spec: VehicleSpec;
  /** Can the player drive it? Parked AI traffic cannot. */
  drivable: boolean;
  color?: number;
}

/**
 * A vehicle in the world: real physics plus its generated visuals.
 *
 * Doors are hinged panels that actually swing, the wheels follow their
 * suspension, and the chassis transform comes straight off the rigid body, so
 * body roll, pitch under braking and being shoved by a collision all appear
 * without any hand-authored animation.
 */
export class Vehicle {
  public readonly group: THREE.Group;
  public readonly midLod: THREE.Group;
  public readonly lodProxy: THREE.Mesh;
  public readonly physics: RapierVehicle;
  public readonly definition: VehicleDefinition;

  /** Driver's seat, in vehicle-local space. The character parents to this. */
  public readonly seatAnchor: THREE.Object3D;

  /** Signed forward speed in m/s. */
  public get speed(): number {
    return this.physics.forwardSpeed;
  }

  public get steerAngle(): number {
    return this.physics.steerAngle;
  }

  public get yaw(): number {
    return this.physics.yaw();
  }

  public get crashImpulse(): number {
    return this.physics.crashImpulse;
  }

  public get isBraking(): boolean {
    return this.physics.isBraking;
  }

  public get isBoosting(): boolean {
    return this.boostActive;
  }

  public get isFlipped(): boolean {
    return this.physics.flipped;
  }

  /** True for the single frame on which a jump ends. */
  public get justLanded(): boolean {
    return this.physics.justLanded;
  }

  /** 0..1 severity of that landing. */
  public get landingImpact(): number {
    return this.physics.landingImpact;
  }

  /** True while the vehicle is off the ground. */
  public get isAirborne(): boolean {
    return this.physics.airborne;
  }

  /** Seconds spent in the air on the current jump (0 on the ground). */
  public get airTime(): number {
    return this.physics.airTime;
  }

  /** Air time of the jump that just ended — valid on the `justLanded` frame. */
  public get lastJumpAirTime(): number {
    return this.physics.lastJumpAirTime;
  }

  public get isAircraft(): boolean {
    return Boolean(this.definition.spec.flightMode);
  }

  public get rotorSpeed(): number {
    return this.physics.rotorSpeed;
  }

  /** Handbrake is down: the car is sliding, so the tyres should squeal. */
  public get isSliding(): boolean {
    return Math.abs(this.physics.lateralSpeed) > 3.2;
  }

  private visual: VehicleVisual;
  private readonly midLodPaint: THREE.MeshStandardMaterial;
  /** Current body colour — mutable so the garage can repaint at runtime. */
  public color?: number;
  /** Nitro boost multiplier while boosting (garage upgrades raise this). */
  public boostMultiplier = 1.55;
  private paintClones = new Map<THREE.Material, THREE.Material>();
  private neonMesh: THREE.Mesh | null = null;
  private readonly rideHeight: number;
  public readonly driveGroup = new THREE.Group();
  private prevPos = new THREE.Vector3();
  private physPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();
  private physQuat = new THREE.Quaternion();

  private boostActive = false;
  public fuel = 100;
  public cargoRampOpen = true;
  private cargoRampCurrent = 1;
  public damageHits = 0;
  public isBurning = false;
  private fireGroup: THREE.Group | null = null;
  private flamePuffs: Array<{ mesh: THREE.Mesh; phase: number; speed: number; radius: number }> = [];
  private smokePuffs: Array<{ mesh: THREE.Mesh; phase: number; speed: number; driftX: number; driftZ: number }> = [];
  private fireTime = 0;
  private exhaustGroup: THREE.Group | null = null;
  private exhaustFlames: THREE.Mesh[] = [];
  private exhaustGasPuffs: Array<{ mesh: THREE.Mesh; phase: number }> = [];
  private backfireTimer = 0;
  private prevBoosting = false;
  private doorTarget = 0;
  private doorCurrent = 0;
  /** Which side's door is open: +1 right, -1 left, 0 none. */
  private openSide = 1;
  private wheelSpin: number[] = [];
  private wheelSuspSmooth: number[] = [];
  private readonly rearWheelIndices: [number, number];
  private readonly driftWheelPositions = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly driftBodyPosition = new THREE.Vector3();
  private readonly driftBodyRotation = new THREE.Quaternion();
  private readonly driftWheelLocal = new THREE.Vector3();

  constructor(
    physics: PhysicsWorld,
    definition: VehicleDefinition,
    x: number,
    z: number,
    yaw = 0,
    color?: number,
    spawnY?: number,
  ) {
    this.definition = definition;
    this.color = color ?? definition.color;

    // Spawn with the wheels just touching: chassis origin sits one suspension
    // rest length plus one tyre radius above the road, plus a hair so it does
    // not start interpenetrating the ground.
    const spec = definition.spec;
    const rearZ = Math.min(...spec.wheels.map((wheel) => wheel.mount[2]));
    const rearWheels = spec.wheels
      .map((wheel, index) => ({ wheel, index }))
      .filter(({ wheel }) => wheel.mount[2] === rearZ);
    const leftRear = rearWheels.reduce((left, current) =>
      current.wheel.mount[0] < left.wheel.mount[0] ? current : left,
    );
    const rightRear = rearWheels.reduce((right, current) =>
      current.wheel.mount[0] > right.wheel.mount[0] ? current : right,
    );
    this.rearWheelIndices = [leftRear.index, rightRear.index];
    const resolvedSpawnY =
      spawnY ??
      Math.max(...spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1])) + 0.05;
    this.rideHeight = resolvedSpawnY;

    this.physics = new RapierVehicle(physics, spec, x, resolvedSpawnY, z, yaw);

    this.group = new THREE.Group();
    this.group.name = `${definition.id}`;
    this.group.add(this.driveGroup);

    // A compact 3D silhouette bridges the detailed model and the far proxy.
    this.midLod = new THREE.Group();
    this.midLod.visible = false;
    this.midLodPaint = new THREE.MeshStandardMaterial({
      color: color ?? definition.color ?? 0x64748b,
      roughness: 0.28,
      metalness: 0.48,
    });
    const body = new THREE.Mesh(_midLodBoxGeometry, this.midLodPaint);
    body.scale.set(spec.half[0] * 1.82, spec.half[1] * 0.7, spec.half[2] * 1.82);
    body.position.y = spec.half[1] * 0.48;
    this.midLod.add(body);
    const cabin = new THREE.Mesh(_midLodBoxGeometry, _midLodGlassMaterial);
    cabin.scale.set(spec.half[0] * 1.42, spec.half[1] * 0.55, spec.half[2] * 0.78);
    cabin.position.set(0, spec.half[1] * 1.08, spec.half[2] * 0.08);
    this.midLod.add(cabin);
    for (const xSign of [-1, 1]) {
      for (const zSign of [-1, 1]) {
        const wheel = new THREE.Mesh(_midLodWheelGeometry, _midLodTireMaterial);
        wheel.scale.set(spec.half[0] * 0.28, spec.half[1] * 0.46, spec.half[1] * 0.46);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(
          xSign * spec.half[0] * 0.8,
          spec.half[1] * 0.18,
          zSign * spec.half[2] * 0.68,
        );
        this.midLod.add(wheel);
      }
    }
    this.group.add(this.midLod);

    // Lightweight 12-tri silhouette for the far distance.
    this.lodProxy = new THREE.Mesh(
      new THREE.BoxGeometry(spec.half[0] * 1.9, spec.half[1] * 1.35, spec.half[2] * 1.9),
      new THREE.MeshStandardMaterial({
        color: color ?? definition.color,
        roughness: 0.5,
        metalness: 0.35,
      }),
    );
    this.lodProxy.position.y = spec.half[1] * 0.68;
    this.lodProxy.visible = false;
    this.lodProxy.matrixAutoUpdate = false;
    this.lodProxy.updateMatrix();
    this.group.add(this.lodProxy);

    const built = buildVehicleVisual(definition.id, spec, color ?? definition.color);
    this.visual = built;

    // Drop the body so its tyres meet the physics ground plane.
    built.root.position.y = built.groundDropY ?? 0;
    this.driveGroup.add(built.root);
    this.seatAnchor = built.seatAnchor;
    this.wheelSpin = spec.wheels.map(() => 0);
    this.wheelSuspSmooth = spec.wheels.map((w) => w.suspensionRest);

    if (!built.wheelsAreInPlace) {
      // Generated wheels live in chassis space, outside the shifted body, so
      // the suspension code can place them without the body offset skewing it.
      for (const wheel of built.wheels) this.driveGroup.add(wheel);
    }

    this.syncTransform(0, true);
  }

  /** Teleports the vehicle cleanly and resets velocity + interpolation buffers. */
  public teleport(x: number, y: number, z: number, yaw = 0): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.physics.body.setTranslation({ x, y, z }, true);
    this.physics.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.physics.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.physics.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.syncTransform(1, true);
  }

  public refuel(): void {
    this.fuel = 100;
  }

  public toggleCargoRamp(): boolean {
    this.cargoRampOpen = !this.cargoRampOpen;
    return this.cargoRampOpen;
  }

  /** Reset/repair damage and fire on this single vehicle without refilling fuel. */
  public repairOnly(): void {
    this.setDamageLevel(0);
    const t = this.physics.body.translation();
    this.physics.teleportTo(t.x, Math.max(0.8, t.y + 0.9), t.z, this.yaw);
    this.setDoor(false);
  }

  /** Step the physics. Call once per fixed timestep. */
  public step(dt: number, controls: VehicleControls): void {
    this.prevPos.copy(this.physPos);
    this.prevQuat.copy(this.physQuat);

    let effectiveControls = controls;
    if (controls.hasDriver) {
      const drainRate = 0.22 + controls.throttle * 0.55 + (this.boostActive ? 0.65 : 0);
      this.fuel = Math.max(0, this.fuel - drainRate * dt);
      if (this.fuel <= 0) {
        this.fuel = 0;
        this.boostActive = false;
        effectiveControls = {
          ...controls,
          throttle: 0,
          brake: this.physics.forwardSpeed > 0.5 ? controls.brake : 0,
          climb: 0,
        };
      }
    }

    this.physics.engineBoost = this.boostActive ? this.boostMultiplier : 1;
    this.physics.step(dt, effectiveControls);

    const t = this.physics.body.translation();
    const r = this.physics.body.rotation();
    this.physPos.set(t.x, t.y, t.z);
    this.physQuat.set(r.x, r.y, r.z, r.w);

    this.syncWheels(dt);
    this.syncDoorVisual(dt);
    this.syncCargoRamp(dt);
    this.syncDetails(dt);
    this.updateFireAnimation(dt);
    this.updateExhaustBackfire(dt);
  }

  public setPerformanceTuning(tuning: VehiclePerformanceTuning | null): void {
    this.physics.setPerformanceTuning(tuning);
  }

  /**
   * Runtime repaint for the garage. Matches body-ish materials by name or by
   * clearcoat (makePaint's signature), skips glass/lights/tyres, and clones
   * materials first so shared GLTF resources never bleed across vehicles.
   */
  public applyPaint(color: number): void {
    this.color = color;
    const col = new THREE.Color(color);
    this.midLodPaint.color.copy(col);
    const skip = /glass|window|windshield|lamp|light|tyre|tire|wheel|chrome|neon|glow|emissive|afterburner|rotor|flame|smoke|fire/i;
    const bodyish = /paint|body|shell|hood|roof|door|fender|bonnet|boot|trunk|panel|chassis|frame/i;
    this.driveGroup.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const isArray = Array.isArray(mesh.material);
      const mats: THREE.Material[] = isArray ? [...(mesh.material as THREE.Material[])] : [mesh.material as THREE.Material];
      let changed = false;
      const next = mats.map((m) => {
        const name = (m.name ?? '').toLowerCase();
        if (skip.test(name)) return m;
        const phys = m as THREE.MeshPhysicalMaterial;
        const isPaint = bodyish.test(name) || ((phys.clearcoat ?? 0) > 0.3 && (phys.transmission ?? 0) === 0);
        if (!isPaint) return m;
        let clone = this.paintClones.get(m);
        if (!clone) {
          clone = m.clone();
          clone.name = m.name;
          this.paintClones.set(m, clone);
        }
        (clone as THREE.MeshStandardMaterial).color.copy(col);
        changed = true;
        return clone;
      });
      if (changed) {
        mesh.material = (isArray ? next : next[0]) as THREE.Material | THREE.Material[];
      }
    });
  }

  /** Garage neon underglow: a soft additive glow pad under the chassis. */
  public setNeon(on: boolean, color = 0x22d3ee): void {
    if (!on) {
      if (this.neonMesh) {
        this.neonMesh.removeFromParent();
        this.neonMesh.geometry.dispose();
        (this.neonMesh.material as THREE.Material).dispose();
        this.neonMesh = null;
      }
      return;
    }
    if (!this.neonMesh) {
      const geo = new THREE.PlaneGeometry(3.6 * 1.3, 6.6 * 1.3);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      this.neonMesh = new THREE.Mesh(geo, mat);
      this.neonMesh.position.y = -this.rideHeight + 0.14;
      this.neonMesh.renderOrder = 1;
      this.driveGroup.add(this.neonMesh);
    } else {
      (this.neonMesh.material as THREE.MeshBasicMaterial).color.setHex(color);
    }
  }

  /** Rear tire contact points in world space, reused by persistent drift marks. */
  public getDriftWheelPositions(): readonly THREE.Vector3[] {
    const translation = this.physics.body.translation();
    const rotation = this.physics.body.rotation();
    this.driftBodyPosition.set(translation.x, translation.y, translation.z);
    this.driftBodyRotation.set(rotation.x, rotation.y, rotation.z, rotation.w);

    for (let side = 0; side < this.rearWheelIndices.length; side++) {
      const index = this.rearWheelIndices[side];
      const wheel = this.definition.spec.wheels[index];
      const state = this.physics.wheelVisual(index);
      this.driftWheelLocal
        .set(
          wheel.mount[0],
          wheel.mount[1] - state.suspension - wheel.radius + 0.025,
          wheel.mount[2],
        )
        .applyQuaternion(this.driftBodyRotation);
      this.driftWheelPositions[side].copy(this.driftBodyPosition).add(this.driftWheelLocal);
    }

    return this.driftWheelPositions;
  }

  /** Build controls from the raw input state. */
  public controlsFromInput(input: InputState, hasDriver: boolean): VehicleControls {
    if (!hasDriver) {
      // Engage parking brake when unmanned so buses/cars never creep on their own
      return { throttle: 0, brake: 0, handbrake: 1, steer: 0, climb: 0, dive: 0, hasDriver: false };
    }
    this.boostActive = Boolean(input.sprint && input.forward);
    return {
      throttle: input.forward ? 1 : 0,
      // S is the brake *and* the reverse pedal; the physics decides which.
      brake: input.backward ? 1 : 0,
      handbrake: this.definition.spec.flightMode ? 0 : input.jump ? 1 : 0,
      steer: (input.left ? 1 : 0) - (input.right ? 1 : 0),
      climb: input.jump ? 1 : 0,
      dive: input.crouch ? 1 : 0,
      hasDriver: true,
    };
  }

  /** Copy the interpolated body transform onto the visual root. */
  public interpolate(alpha: number): void {
    this.group.position.lerpVectors(this.prevPos, this.physPos, alpha);
    this.group.quaternion.slerpQuaternions(this.prevQuat, this.physQuat, alpha);
  }

  private syncTransform(alpha: number, snap: boolean): void {
    if (snap) {
      const t = this.physics.body.translation();
      const r = this.physics.body.rotation();
      this.physPos.set(t.x, t.y, t.z);
      this.physQuat.set(r.x, r.y, r.z, r.w);
      this.prevPos.copy(this.physPos);
      this.prevQuat.copy(this.physQuat);
      this.group.position.copy(this.physPos);
      this.group.quaternion.copy(this.physQuat);
    } else {
      this.interpolate(alpha);
    }
  }

  /**
   * Place every wheel from the sim: suspension travel along Y, steering about
   * Y, and the accumulated spin about X, so the tyres genuinely track the road.
   */
  private syncWheels(dt: number): void {
    const spec = this.definition.spec;
    const tuned = this.physics.hasPerformanceTuning;

    // Wheels that are part of a loaded model only rotate; they are already
    // modelled in the right place, so repositioning them would tear the car
    // apart or double them up.
    const scale = this.visual.modelScale ?? 1;

    if (this.visual.wheelsAreInPlace) {
      const inPlace = this.visual.inPlaceWheels;
      if (!inPlace) return;
      for (let i = 0; i < inPlace.length; i++) {
        const w = inPlace[i];
        const specIdx = w.specIndex ?? i;
        if (specIdx >= spec.wheels.length) continue;
        const state = this.physics.wheelVisual(specIdx);
        // Always integrate wheel spin from actual ground speed so GLB wheels
        // (Fortuner, Defender, etc.) rotate smoothly even across suspension bumps.
        const radius = Math.max(0.15, spec.wheels[specIdx].radius);
        const speedSpin = (this.physics.forwardSpeed / radius) * dt;
        const rotation =
          tuned || Math.abs(this.physics.forwardSpeed) > 0.04
            ? (this.wheelSpin[specIdx] += speedSpin)
            : (this.wheelSpin[specIdx] = state.rotation);
        const smoothSusp = THREE.MathUtils.lerp(
          this.wheelSuspSmooth[specIdx] ?? w.restLen,
          state.suspension,
          Math.min(1, dt * 14),
        );
        this.wheelSuspSmooth[specIdx] = smoothSusp;
        const maxTravel =
          this.definition.id.startsWith('f1-')
            ? 0.025
            : (spec.maxSuspensionTravel * 0.72) / scale;
        const rawTravel = THREE.MathUtils.clamp(
          (w.restLen - smoothSusp) / scale,
          this.definition.id.startsWith('f1-') ? -0.015 : -0.04,
          maxTravel,
        );
        const travel = Math.abs(rawTravel) < 0.003 ? 0 : rawTravel;
        w.object.position.copy(w.restPos).addScaledVector(w.parentUp, travel);
        _wheelSteerQ.setFromAxisAngle(w.up, state.steer);
        _wheelSpinQ.setFromAxisAngle(w.axle, rotation);
        w.object.quaternion.copy(w.rest).multiply(_wheelSteerQ).multiply(_wheelSpinQ);
      }
      return;
    }

    for (let i = 0; i < this.visual.wheels.length && i < spec.wheels.length; i++) {
      const wheel = this.visual.wheels[i];
      const w = spec.wheels[i];
      const state = this.physics.wheelVisual(i);
      const rotation = tuned
        ? (this.wheelSpin[i] += (this.physics.forwardSpeed / w.radius) * dt)
        : state.rotation;
      const smoothSusp = THREE.MathUtils.lerp(
        this.wheelSuspSmooth[i] ?? w.suspensionRest,
        state.suspension,
        Math.min(1, dt * 26),
      );
      this.wheelSuspSmooth[i] = smoothSusp;
      const minSusp = w.suspensionRest - spec.maxSuspensionTravel * 0.65;
      const clampedSusp = THREE.MathUtils.clamp(smoothSusp, minSusp, w.suspensionRest + 0.04);

      wheel.position.set(w.mount[0], w.mount[1] - clampedSusp, w.mount[2]);
      wheel.rotation.order = 'YXZ';
      wheel.rotation.set(rotation, state.steer, 0);
      this.wheelSpin[i] = rotation;
    }
  }

  /** Swing the doors open or shut. */
  private syncDoorVisual(dt: number): void {
    const openCount = this.visual.doors.length;
    if (openCount === 0) return;

    const rate = 2.6;
    const delta = this.doorTarget - this.doorCurrent;
    if (Math.abs(delta) <= rate * dt) {
      this.doorCurrent = this.doorTarget;
    } else {
      this.doorCurrent += Math.sign(delta) * rate * dt;
    }

    // Ease so the door settles rather than snapping at the end of its travel.
    const eased = this.doorCurrent * this.doorCurrent * (3 - 2 * this.doorCurrent);

    // Pick only the single front-most door on the requested entry side.
    let targetDoor: (typeof this.visual.doors)[number] | null = null;
    for (const door of this.visual.doors) {
      if (this.openSide !== 0 && Math.sign(door.sign) !== Math.sign(this.openSide)) continue;
      if (!targetDoor || door.pivot.position.z > targetDoor.pivot.position.z) {
        targetDoor = door;
      }
    }

    for (const door of this.visual.doors) {
      const amount = door === targetDoor ? eased : 0;
      // Negative rotation about Y swings the panel outward on the right (+X).
      door.pivot.rotation.y = -door.sign * amount * door.maxAngle;
    }
  }

  private syncCargoRamp(dt: number): void {
    const pivot = this.visual.cargoRampPivot;
    if (!pivot) return;
    const target = this.cargoRampOpen ? 1 : 0;
    this.cargoRampCurrent = THREE.MathUtils.lerp(
      this.cargoRampCurrent,
      target,
      Math.min(1, dt * 3.5),
    );
    // Open = +0.34 rad (lowered onto ground), Closed = 0.0 rad (flush in modeled closed state)
    pivot.rotation.x = THREE.MathUtils.lerp(0.0, 0.34, this.cargoRampCurrent);
  }

  private syncDetails(dt: number): void {
    // Brake lamps light red on the pedal; reverse lamps glow white when reversing.
    const braking = this.physics.isBraking || this.physics.isHandbraking;
    const target = braking ? 4.2 : 0.45;
    const mat = this.visual.brakeLightMat;
    mat.emissiveIntensity = THREE.MathUtils.lerp(
      mat.emissiveIntensity,
      target,
      Math.min(1, dt * 14),
    );

    const revMat = this.visual.reverseLightMat;
    if (revMat) {
      const revTarget = this.physics.isReversing ? 3.8 : 0.0;
      revMat.emissiveIntensity = THREE.MathUtils.lerp(
        revMat.emissiveIntensity,
        revTarget,
        Math.min(1, dt * 16),
      );
    }

    // Steering wheel follows the road wheels.
    if (this.visual.steeringWheel) {
      const ratio = this.physics.steerAngle / Math.max(0.01, this.definition.spec.maxSteer);
      this.visual.steeringWheel.rotation.z = THREE.MathUtils.lerp(
        this.visual.steeringWheel.rotation.z,
        -ratio * 2.1,
        Math.min(1, dt * 10),
      );
    }

    // Aircraft rotor / jet afterburner animation
    if (this.definition.spec.flightMode === 'helicopter') {
      const rSpeed = this.physics.rotorSpeed;
      const mainRotor = this.visual.root.getObjectByName('heli-main-rotor');
      if (mainRotor) mainRotor.rotation.y += dt * (2 + rSpeed * 32);
      const tailRotor = this.visual.root.getObjectByName('heli-tail-rotor');
      if (tailRotor) tailRotor.rotation.x += dt * (3 + rSpeed * 42);
    } else if (this.definition.spec.flightMode === 'plane') {
      const rSpeed = this.physics.rotorSpeed;
      const boostScale = this.boostActive ? 1.65 : 1.0;
      this.visual.root.traverse((obj) => {
        if (obj.name === 'jet-afterburner') {
          const flameScale = Math.max(0.05, rSpeed * boostScale * (0.85 + Math.random() * 0.3));
          obj.scale.set(1, flameScale, 1);
          obj.visible = rSpeed > 0.15;
        }
      });
    }
  }

  /**
   * Open or close a door. `side` is +1 for the driver's (right-hand drive,
   * as in India) and -1 for the passenger side.
   */
  public setDoor(open: boolean, side?: number): void {
    if (side !== undefined) {
      this.openSide = side;
    }
    this.doorTarget = open ? 1 : 0;
  }

  public get doorOpenAmount(): number {
    return this.doorCurrent;
  }

  /** Where a character should stand to get in or out. */
  public getDoorPosition(side = 1): THREE.Vector3 {
    const spec = this.definition.spec;
    // Just outside the driver's door, at the B-pillar.
    const halfWidth = spec.half[0];
    const local = new THREE.Vector3(
      side * (halfWidth + 0.55),
      spec.half[1] + 0.35,
      0.25,
    );
    return local.applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  /** A safe spot on the ground beside the car, used when climbing out. */
  public getExitPosition(side = 1): THREE.Vector3 {
    const spec = this.definition.spec;
    const yaw = this.yaw;
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const reach = spec.half[0] + 0.75;
    return new THREE.Vector3(
      this.group.position.x + rightX * reach * side,
      0.1,
      this.group.position.z + rightZ * reach * side,
    );
  }

  /** World position of the seat, for placing the seated character. */
  public getSeatWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    return this.seatAnchor.getWorldPosition(target);
  }

  public stopImmediate(): void {
    this.physics.stopImmediate();
  }

  /** Half-extents used for footprint tests against pedestrians. */
  public get halfWidth(): number {
    return this.definition.spec.half[0];
  }

  public get halfLength(): number {
    return this.definition.spec.half[2];
  }

  public get mass(): number {
    return this.definition.spec.mass;
  }

  /** Bleed off forward speed, e.g. after clipping a pedestrian. */
  public loseSpeed(amount: number): void {
    this.physics.loseSpeed(amount);
  }

  public setGiantScale(scale: number): void {
    this.driveGroup.scale.setScalar(scale);
  }

  /** Put the car back on its wheels a little way up the road. */
  public recover(): void {
    const t = this.physics.body.translation();
    this.physics.teleportTo(t.x, t.y + 1.1, t.z, this.yaw + Math.PI);
    this.setDoor(false);
  }

  public applyExplosionDamage(hits = 1): void {
    this.setDamageLevel(this.damageHits + hits);
  }

  public setDamageLevel(level: number): void {
    this.damageHits = Math.max(0, Math.min(4, level));
    if (this.damageHits === 0) {
      this.visual.root.rotation.set(0, 0, 0);
      this.isBurning = false;
      if (this.fireGroup) {
        this.driveGroup.remove(this.fireGroup);
        this.fireGroup = null;
        this.flamePuffs = [];
        this.smokePuffs = [];
      }
      return;
    }

    // Visible body denting/warping proportional to damage hits
    const tiltSide = this.damageHits % 2 === 0 ? 1 : -1;
    this.visual.root.rotation.z = tiltSide * 0.045 * Math.min(3, this.damageHits);
    this.visual.root.rotation.x = -0.03 * Math.min(3, this.damageHits);

    if (this.damageHits >= 2 && !this.isBurning) {
      this.isBurning = true;
      const fg = new THREE.Group();
      const half = this.definition.spec.half;
      fg.position.set(0, half[1] * 0.78, half[2] * 0.52);

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const flameMat = new THREE.MeshBasicMaterial({
        color: 0xff4d00,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const emberMat = new THREE.MeshBasicMaterial({
        color: 0xff8800,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const puffGeo = new THREE.DodecahedronGeometry(0.24, 1);
      for (let i = 0; i < 10; i++) {
        const mat = (i % 3 === 0 ? coreMat : i % 3 === 1 ? flameMat : emberMat).clone();
        const m = new THREE.Mesh(puffGeo, mat);
        fg.add(m);
        this.flamePuffs.push({
          mesh: m,
          phase: i / 10,
          speed: 1.6 + (i % 4) * 0.35,
          radius: 0.16 + (i % 3) * 0.14,
        });
      }

      const smokeGeo = new THREE.DodecahedronGeometry(0.36, 1);
      for (let i = 0; i < 6; i++) {
        const sMat = new THREE.MeshStandardMaterial({
          color: 0x181c24,
          roughness: 0.95,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
        });
        const sm = new THREE.Mesh(smokeGeo, sMat);
        fg.add(sm);
        this.smokePuffs.push({
          mesh: sm,
          phase: i / 6,
          speed: 0.55 + (i % 3) * 0.12,
          driftX: ((i % 2) * 2 - 1) * 0.35,
          driftZ: -0.45 - (i % 2) * 0.25,
        });
      }

      this.driveGroup.add(fg);
      this.fireGroup = fg;
    }
  }

  public repairAndReset(x: number, z: number, yaw: number): void {
    this.setDamageLevel(0);
    this.refuel();
    const spec = this.definition.spec;
    const spawnY = Math.max(...spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1])) + 0.05;
    this.teleport(x, spawnY, z, yaw);
    this.setDoor(false);
  }

  private updateFireAnimation(dt: number): void {
    if (!this.isBurning) return;
    this.fireTime += dt;

    for (const f of this.flamePuffs) {
      const t = (this.fireTime * f.speed + f.phase) % 1;
      const angle = f.phase * Math.PI * 2 + this.fireTime * 4.0;
      f.mesh.position.set(
        Math.cos(angle) * f.radius * (1 - t * 0.6),
        t * 1.45,
        Math.sin(angle) * f.radius * (1 - t * 0.6),
      );
      const s = (1 - t * 0.72) * (0.85 + Math.sin(this.fireTime * 18 + f.phase * 9) * 0.22);
      f.mesh.scale.set(s, s * (1.2 + t * 0.8), s);
      f.mesh.rotation.y += dt * 4;
      (f.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.88;
    }

    for (const sm of this.smokePuffs) {
      const t = (this.fireTime * sm.speed + sm.phase) % 1;
      sm.mesh.position.set(
        sm.driftX * t * 1.6 + Math.sin(this.fireTime * 2.5 + sm.phase * 6) * 0.18,
        0.75 + t * 3.1,
        sm.driftZ * t * 1.5,
      );
      const s = 0.75 + t * 2.1;
      sm.mesh.scale.setScalar(s);
      sm.mesh.rotation.x += dt * 1.1;
      sm.mesh.rotation.y += dt * 1.4;
      (sm.mesh.material as THREE.MeshStandardMaterial).opacity = Math.sin(t * Math.PI) * 0.58;
    }
  }

  private ensureExhaustFx(): void {
    if (this.exhaustGroup) return;
    const grp = new THREE.Group();
    const half = this.definition.spec.half;
    const rearZ = -(half[2] + 0.05);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xff1e00,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flameGeo = new THREE.ConeGeometry(0.14, 0.85, 8);
    flameGeo.rotateX(-Math.PI / 2);
    for (const side of [-1, 1]) {
      const f = new THREE.Mesh(flameGeo, flameMat.clone());
      f.position.set(side * 0.36, 0.35, rearZ - 0.35);
      f.visible = false;
      grp.add(f);
      this.exhaustFlames.push(f);
    }

    const gasGeo = new THREE.DodecahedronGeometry(0.24, 1);
    for (let i = 0; i < 6; i++) {
      const gMat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0xdc2626 : 0xef4444,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const gm = new THREE.Mesh(gasGeo, gMat);
      gm.visible = false;
      grp.add(gm);
      this.exhaustGasPuffs.push({ mesh: gm, phase: i / 6 });
    }
    this.driveGroup.add(grp);
    this.exhaustGroup = grp;
  }

  public triggerBackfire(duration = 0.35): void {
    this.backfireTimer = Math.max(this.backfireTimer, duration);
  }

  private updateExhaustBackfire(dt: number): void {
    if (this.prevBoosting && !this.boostActive && Math.abs(this.speed) > 10) {
      this.backfireTimer = 0.42;
    }
    this.prevBoosting = this.boostActive;
    if (this.backfireTimer > 0) this.backfireTimer = Math.max(0, this.backfireTimer - dt);

    const active = this.boostActive || this.backfireTimer > 0;
    if (!active) {
      if (this.exhaustGroup) {
        for (const f of this.exhaustFlames) f.visible = false;
        for (const g of this.exhaustGasPuffs) g.mesh.visible = false;
      }
      return;
    }

    this.ensureExhaustFx();
    const tNow = performance.now() * 0.015;
    const half = this.definition.spec.half;
    const rearZ = -(half[2] + 0.05);

    for (let i = 0; i < this.exhaustFlames.length; i++) {
      const f = this.exhaustFlames[i];
      f.visible = true;
      const flicker = 0.7 + Math.abs(Math.sin(tNow * 2.2 + i * 1.7)) * 0.9;
      f.scale.set(0.85 + flicker * 0.3, 0.85 + flicker * 0.3, flicker);
      (f.material as THREE.MeshBasicMaterial).opacity = 0.75 + Math.random() * 0.25;
    }

    for (let i = 0; i < this.exhaustGasPuffs.length; i++) {
      const gp = this.exhaustGasPuffs[i];
      gp.mesh.visible = true;
      const t = (tNow * 0.14 + gp.phase) % 1;
      const side = i % 2 === 0 ? -1 : 1;
      gp.mesh.position.set(
        side * 0.36 + Math.sin(t * 6 + i) * 0.16,
        0.36 + t * 0.48,
        rearZ - 0.35 - t * 2.4,
      );
      gp.mesh.scale.setScalar(0.65 + t * 1.85);
      (gp.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.6;
    }
  }
}
