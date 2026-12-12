import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import {
  RapierVehicle,
  type VehicleControls,
  type VehicleSpec,
} from '../physics/VehiclePhysics';
import type { InputState } from '../types';
import { buildVehicleVisual, type VehicleVisual } from './vehicle/VehicleBuilders';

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

  /** Handbrake is down: the car is sliding, so the tyres should squeal. */
  public get isSliding(): boolean {
    return Math.abs(this.physics.lateralSpeed) > 3.2;
  }

  private visual: VehicleVisual;
  public readonly color?: number;
  private driveGroup = new THREE.Group();
  private prevPos = new THREE.Vector3();
  private physPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();
  private physQuat = new THREE.Quaternion();

  private boostActive = false;
  private doorTarget = 0;
  private doorCurrent = 0;
  /** Which side's door is open: +1 right, -1 left, 0 none. */
  private openSide = 1;
  private wheelSpin: number[] = [];

  constructor(
    physics: PhysicsWorld,
    definition: VehicleDefinition,
    x: number,
    z: number,
    yaw = 0,
    color?: number,
  ) {
    this.definition = definition;
    this.color = color ?? definition.color;

    // Spawn with the wheels just touching: chassis origin sits one suspension
    // rest length plus one tyre radius above the road, plus a hair so it does
    // not start interpenetrating the ground.
    const spec = definition.spec;
    const spawnY =
      Math.max(...spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1])) + 0.05;

    this.physics = new RapierVehicle(physics, spec, x, spawnY, z, yaw);

    this.group = new THREE.Group();
    this.group.name = `${definition.id}`;
    this.group.add(this.driveGroup);

    const built = buildVehicleVisual(definition.id, spec, color ?? definition.color);
    this.visual = built;

    // Drop the body so its tyres meet the physics ground plane.
    built.root.position.y = built.groundDropY ?? 0;
    this.driveGroup.add(built.root);
    this.seatAnchor = built.seatAnchor;
    this.wheelSpin = spec.wheels.map(() => 0);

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

  /** Step the physics. Call once per fixed timestep. */
  public step(dt: number, controls: VehicleControls): void {
    this.prevPos.copy(this.physPos);
    this.prevQuat.copy(this.physQuat);

    this.physics.engineBoost = this.boostActive ? 1.55 : 1;
    this.physics.step(dt, controls);

    const t = this.physics.body.translation();
    const r = this.physics.body.rotation();
    this.physPos.set(t.x, t.y, t.z);
    this.physQuat.set(r.x, r.y, r.z, r.w);

    this.syncWheels();
    this.syncDoorVisual(dt);
    this.syncDetails(dt);
  }

  /** Build controls from the raw input state. */
  public controlsFromInput(input: InputState, hasDriver: boolean): VehicleControls {
    if (!hasDriver) {
      return { throttle: 0, brake: 0, handbrake: 0, steer: 0 };
    }
    this.boostActive = Boolean(input.sprint && input.forward);
    return {
      throttle: input.forward ? 1 : 0,
      // S is the brake *and* the reverse pedal; the physics decides which.
      brake: input.backward ? 1 : 0,
      handbrake: input.jump ? 1 : 0,
      steer: (input.left ? 1 : 0) - (input.right ? 1 : 0),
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
  private syncWheels(): void {
    const spec = this.definition.spec;

    // Wheels that are part of a loaded model only rotate; they are already
    // modelled in the right place, so repositioning them would tear the car
    // apart or double them up.
    if (this.visual.wheelsAreInPlace) {
      const inPlace = this.visual.inPlaceWheels;
      if (!inPlace) return;
      for (let i = 0; i < inPlace.length; i++) {
        const w = inPlace[i];
        const specIdx = w.specIndex ?? i;
        if (specIdx >= spec.wheels.length) continue;
        const state = this.physics.wheelVisual(specIdx);
        const travel = THREE.MathUtils.clamp(w.restLen - state.suspension, -0.08, spec.maxSuspensionTravel * 0.55);
        w.object.position.copy(w.restPos).addScaledVector(w.parentUp, travel);
        const steerQ = new THREE.Quaternion().setFromAxisAngle(w.up, state.steer);
        const spinQ = new THREE.Quaternion().setFromAxisAngle(w.axle, state.rotation);
        w.object.quaternion.copy(w.rest).multiply(steerQ).multiply(spinQ);
      }
      return;
    }

    for (let i = 0; i < this.visual.wheels.length && i < spec.wheels.length; i++) {
      const wheel = this.visual.wheels[i];
      const w = spec.wheels[i];
      const state = this.physics.wheelVisual(i);
      const minSusp = w.suspensionRest - spec.maxSuspensionTravel * 0.55;
      const clampedSusp = Math.max(minSusp, state.suspension);

      wheel.position.set(w.mount[0], w.mount[1] - clampedSusp, w.mount[2]);
      wheel.rotation.order = 'YXZ';
      wheel.rotation.set(state.rotation, state.steer, 0);
      this.wheelSpin[i] = state.rotation;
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
}
