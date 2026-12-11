import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { PhysicsWorld } from './PhysicsWorld';

/**
 * Collision layers. Membership is the high 16 bits, filter the low 16 bits.
 * Wheels ray-cast against STATIC only, so a car never rides up onto a
 * pedestrian or another vehicle and never snags on its own chassis.
 */
export const GROUP_STATIC = 0x0001;
export const GROUP_VEHICLE = 0x0002;
export const GROUP_PLAYER = 0x0004;
export const GROUP_PED = 0x0008;

export const groups = (membership: number, filter: number): number =>
  ((membership << 16) | filter) >>> 0;

/** What a vehicle chassis collides with. */
export const VEHICLE_GROUPS = groups(
  GROUP_VEHICLE,
  GROUP_STATIC | GROUP_VEHICLE | GROUP_PLAYER | GROUP_PED,
);
/** What a wheel ray-cast is allowed to see. */
export const VEHICLE_WHEEL_GROUPS = groups(GROUP_VEHICLE, GROUP_STATIC);
export const STATIC_GROUPS = groups(GROUP_STATIC, 0xffff);
export const PED_GROUPS = groups(GROUP_PED, GROUP_STATIC | GROUP_VEHICLE | GROUP_PLAYER);
export const PLAYER_GROUPS = groups(GROUP_PLAYER, GROUP_STATIC | GROUP_VEHICLE | GROUP_PED);

export interface WheelSpec {
  /** Mount point in chassis-local space: x = right, y = up, z = forward. */
  mount: [number, number, number];
  /** Steered wheel (front axle). */
  steer: boolean;
  /** Receives engine torque. */
  drive: boolean;
  /** Receives the handbrake. */
  handbrake: boolean;
  radius: number;
  suspensionRest: number;
  /** Display name, used to match a visual mesh. */
  label: string;
}

export interface VehicleSpec {
  label: string;
  /** Chassis collider half-extents. */
  half: [number, number, number];
  /** Collider offset from body origin. */
  colliderOffset: [number, number, number];
  /** Real kerb weight in kg. */
  mass: number;
  /** Centre of mass, below the geometric centre for rollover stability. */
  centerOfMass: [number, number, number];
  /** Peak drive force in Newtons at the wheels. */
  engineForce: number;
  /** Rear-axle force when the handbrake is pulled. */
  handbrakeForce: number;
  /** Once stopped, this is the reverse force. */
  reverseForce: number;
  /** Top speed in m/s; sets the drag curve. */
  topSpeed: number;
  /** Maximum road-wheel angle at parking speed, radians. */
  maxSteer: number;
  /** How fast the road wheels can turn, radians/second. */
  steerRate: number;
  /** Peak deceleration under full braking, m/s^2. Real road cars: 9-11. */
  brakeDecel: number;
  frictionSlip: number;
  sideFrictionStiffness: number;
  suspensionStiffness: number;
  suspensionCompression: number;
  suspensionRelaxation: number;
  maxSuspensionForce: number;
  maxSuspensionTravel: number;
  wheels: WheelSpec[];
}

export interface VehicleControls {
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** 0..1 */
  handbrake: number;
  /** -1 (right) .. 1 (left) */
  steer: number;
}

const ZERO_CONTROLS: VehicleControls = { throttle: 0, brake: 0, handbrake: 0, steer: 0 };

/** Build a symmetric 4-wheel layout for a given wheelbase and track. */
export function fourWheels(
  wheelbase: number,
  track: number,
  radius: number,
  drive: 'rwd' | 'fwd' | 'awd',
  suspensionRest = 0.32,
): WheelSpec[] {
  const front: WheelSpec[] = [];
  const rear: WheelSpec[] = [];
  for (const side of [-1, 1] as const) {
    front.push({
      mount: [(track / 2) * side, 0, wheelbase / 2],
      steer: true,
      drive: drive === 'fwd' || drive === 'awd',
      handbrake: false,
      radius,
      suspensionRest,
      label: side < 0 ? 'FL' : 'FR',
    });
    rear.push({
      mount: [(track / 2) * side, 0, -wheelbase / 2],
      steer: false,
      drive: drive === 'rwd' || drive === 'awd',
      handbrake: true,
      radius,
      suspensionRest,
      label: side < 0 ? 'RL' : 'RR',
    });
  }
  return [...front, ...rear];
}

/**
 * A car driven by Rapier's ray-cast vehicle controller.
 *
 * The important difference from a hand-rolled model: this never overwrites the
 * chassis velocity. The solver owns velocity, so contacts with walls, trees and
 * other cars actually stop the car instead of being clobbered on the next step.
 * Forces go in through the engine/brake channels and through `addForce`, and
 * CCD stops high-speed tunnelling through thin geometry.
 */
export class RapierVehicle {
  public readonly body: RAPIER.RigidBody;
  public readonly collider: RAPIER.Collider;
  public readonly controller: RAPIER.DynamicRayCastVehicleController;
  public readonly spec: VehicleSpec;

  /** Signed forward speed in m/s, straight from the solver. */
  public forwardSpeed = 0;
  /** Signed lateral (slip) speed in m/s, for drift feedback. */
  public lateralSpeed = 0;
  /** Steering angle actually applied to the front wheels, radians. */
  public steerAngle = 0;
  /** True while the brake pedal is applied and the car is moving. */
  public isBraking = false;
  /** True while actively reversing. */
  public isReversing = false;
  /** True while the handbrake is locked. */
  public isHandbraking = false;
  /** True while a driven wheel is on the throttle. */
  public isDriving = false;
  /** Peak impact magnitude (fraction of speed lost) from the last step. */
  public crashImpulse = 0;
  /** True once the car has tipped onto its roof. */
  public flipped = false;
  /** 0..1 fraction of wheels touching the ground. */
  public groundedFraction = 0;
  /** Multiplier on engine force, used for nitro. 1 = stock. */
  public engineBoost = 1;
  /** True while no wheel is touching anything. */
  public airborne = false;
  /** Seconds spent off the ground in the current jump. */
  public airTime = 0;
  /** Downward speed at the moment of touchdown, m/s. 0 when not landing. */
  public landingSpeed = 0;
  /** True for the single step on which a jump ends. */
  public justLanded = false;
  /** 0..1 severity of that landing, from `landingSpeed`. */
  public landingImpact = 0;

  /** Box inertia about the body axes, kg m^2. */
  private readonly inertia: { x: number; y: number; z: number };
  private prevForwardSpeed = 0;
  private ackermannInner = 0;
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpVec = new THREE.Vector3();

  constructor(
    physics: PhysicsWorld,
    spec: VehicleSpec,
    x: number,
    y: number,
    z: number,
    yaw: number,
  ) {
    this.spec = spec;
    const world = physics.world;

    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      // Light damping keeps the integration stable without feeling mushy.
      .setLinearDamping(0.06)
      .setAngularDamping(0.9)
      // Continuous collision detection: no tunnelling through walls at speed.
      .setCcdEnabled(true)
      // A real mass, so the car shoves pedestrians and other cars properly.
      .setAdditionalMassProperties(
        spec.mass,
        { x: spec.centerOfMass[0], y: spec.centerOfMass[1], z: spec.centerOfMass[2] },
        {
          // Box inertia: a good approximation and far cheaper than exact.
          x: (spec.mass / 12) * ((spec.half[1] * 2) ** 2 + (spec.half[2] * 2) ** 2),
          y: (spec.mass / 12) * ((spec.half[0] * 2) ** 2 + (spec.half[2] * 2) ** 2),
          z: (spec.mass / 12) * ((spec.half[0] * 2) ** 2 + (spec.half[1] * 2) ** 2),
        },
        { x: 0, y: 0, z: 0, w: 1 },
      );

    // The same box inertia that went to Rapier, kept here so the airborne
    // attitude pass can damp each axis by its own inertia rather than guessing.
    this.inertia = {
      x: (spec.mass / 12) * ((spec.half[1] * 2) ** 2 + (spec.half[2] * 2) ** 2),
      y: (spec.mass / 12) * ((spec.half[0] * 2) ** 2 + (spec.half[2] * 2) ** 2),
      z: (spec.mass / 12) * ((spec.half[0] * 2) ** 2 + (spec.half[1] * 2) ** 2),
    };

    this.body = world.createRigidBody(bodyDesc);

    // The chassis box must not touch the road. The origin sits one suspension
    // rest length plus one tyre radius above the ground, so a box centred on
    // it would drag its belly along the tarmac and its friction would fight
    // the engine — the car would accelerate, slow and then roll backwards.
    // Derive the collider height so the lowest face always clears the road.
    const groundOffset = Math.max(
      ...spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1]),
    );
    const clearance = Math.min(0.3, Math.max(0.16, groundOffset * 0.4));
    const colliderY = clearance + spec.half[1] - groundOffset;

    const colDesc = RAPIER.ColliderDesc.cuboid(spec.half[0], spec.half[1], spec.half[2])
      .setFriction(0.9) // the tyres carry the real grip
      .setRestitution(0.06)
      .setCollisionGroups(VEHICLE_GROUPS)
      .setTranslation(spec.colliderOffset[0], colliderY, spec.colliderOffset[2]);

    this.collider = world.createCollider(colDesc, this.body);

    const controller = world.createVehicleController(this.body);
    controller.indexUpAxis = 1; // +Y
    controller.setIndexForwardAxis = 2; // +Z

    for (const w of spec.wheels) {
      controller.addWheel(
        { x: w.mount[0], y: w.mount[1], z: w.mount[2] },
        { x: 0, y: -1, z: 0 }, // suspension pushes down the chassis-local Y
        { x: -1, y: 0, z: 0 }, // axle runs along chassis-local X
        w.suspensionRest,
        w.radius,
      );
    }

    for (let i = 0; i < spec.wheels.length; i++) {
      controller.setWheelSuspensionStiffness(i, spec.suspensionStiffness);
      controller.setWheelSuspensionCompression(i, spec.suspensionCompression);
      controller.setWheelSuspensionRelaxation(i, spec.suspensionRelaxation);
      controller.setWheelMaxSuspensionForce(i, spec.maxSuspensionForce);
      controller.setWheelMaxSuspensionTravel(i, spec.maxSuspensionTravel);
      controller.setWheelFrictionSlip(i, spec.frictionSlip);
      controller.setWheelSideFrictionStiffness(i, spec.sideFrictionStiffness);
    }

    this.controller = controller;
  }

  /** Reset the car: snap it upright at a position and kill all momentum. */
  public teleportTo(x: number, y: number, z: number, yaw: number): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.stopImmediate();
  }

  public stopImmediate(): void {
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.forwardSpeed = 0;
    this.prevForwardSpeed = 0;
    this.lateralSpeed = 0;
    this.steerAngle = 0;
    this.crashImpulse = 0;
  }

  /**
   * Bleed forward speed without touching the lateral or vertical components.
   * Used for glancing momentum costs such as clipping a pedestrian, where a
   * full contact solve would be overkill.
   */
  public loseSpeed(amount: number): void {
    if (amount <= 0) return;
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.tmpQuat);
    const v = this.body.linvel();
    const f = v.x * fwd.x + v.y * fwd.y + v.z * fwd.z;
    if (Math.abs(f) < 0.01) return;
    const sign = Math.sign(f);
    const newF = Math.max(0, Math.abs(f) - amount) * sign;
    const delta = newF - f;
    this.body.setLinvel(
      { x: v.x + fwd.x * delta, y: v.y, z: v.z + fwd.z * delta },
      true,
    );
  }

  /** World-space chassis-local forward vector. */
  public forwardVector(target = new THREE.Vector3()): THREE.Vector3 {
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    return target.set(0, 0, 1).applyQuaternion(this.tmpQuat);
  }

  public yaw(): number {
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    this.tmpVec.set(0, 0, 1).applyQuaternion(this.tmpQuat);
    return Math.atan2(this.tmpVec.x, this.tmpVec.z);
  }

  /** True while no wheel is on the ground — i.e. the car is airborne. */
  public isAirborne(): boolean {
    return this.groundedFraction <= 0.01;
  }

  /**
   * One physics step. `dt` must match the world timestep so the forces below
   * integrate to the accelerations the spec asks for.
   */
  public step(dt: number, controls: VehicleControls = ZERO_CONTROLS): void {
    const { controller, spec } = this;

    // ---- Measure current motion in the chassis frame -----------------------
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.tmpQuat);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.tmpQuat);
    const vel = this.body.linvel();

    const vForward = vel.x * fwd.x + vel.y * fwd.y + vel.z * fwd.z;
    const vLateral = vel.x * right.x + vel.y * right.y + vel.z * right.z;
    this.forwardSpeed = vForward;
    this.lateralSpeed = vLateral;

    // ---- Ground contact ----------------------------------------------------
    let grounded = 0;
    for (let i = 0; i < spec.wheels.length; i++) {
      if (controller.wheelIsInContact(i)) grounded++;
    }
    this.groundedFraction = spec.wheels.length ? grounded / spec.wheels.length : 0;

    // Detect a rollover so the chassis can be auto-righted.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQuat);
    this.flipped = up.y < 0.25;

    // ---- Take-off and touchdown -------------------------------------------
    // `vel` is read before this step's solve, so it still holds the speed the
    // car was falling at when the wheels caught. That is the impact speed.
    this.justLanded = false;
    if (this.groundedFraction <= 0.01) {
      this.airborne = true;
      this.airTime += dt;
    } else {
      // A wheel skipping over a kerb is not a jump, so a landing only counts
      // after a real spell in the air.
      const wasJumping = this.airborne && this.airTime > 0.15;
      this.airborne = false;
      this.airTime = 0;
      this.landingSpeed = wasJumping ? Math.max(0, -vel.y) : 0;
      this.landingImpact = THREE.MathUtils.clamp(this.landingSpeed / 14, 0, 1);
      this.justLanded = wasJumping;
    }

    // ---- Steering ----------------------------------------------------------
    // Wide lock angle (~42 deg) and fast snap-steer so turns feel crisp
    // without needing to hold A/D forever.
    const speedAbs = Math.abs(vForward);
    const speedFactor = THREE.MathUtils.lerp(1.0, 0.68, THREE.MathUtils.clamp(speedAbs / 38, 0, 1));
    const maxSteer = Math.min(0.76, spec.maxSteer * 1.65) * speedFactor;
    const targetSteer = THREE.MathUtils.clamp(controls.steer, -1, 1) * maxSteer;
    const rateMult = Math.abs(controls.steer) < 0.05 ? 2.8 : 2.1;
    const maxDelta = spec.steerRate * rateMult * dt * (this.groundedFraction > 0.1 ? 1 : 0.45);
    this.steerAngle += THREE.MathUtils.clamp(targetSteer - this.steerAngle, -maxDelta, maxDelta);

    // Ackermann: the inner wheel of the turn steers a little tighter.
    this.ackermannInner = THREE.MathUtils.clamp(controls.steer, -1, 1) * 0.13 * speedFactor;

    // ---- Throttle / brake / reverse ---------------------------------------
    // Clean state machine:
    // - W while reversing -> brakes first, then accelerates forward.
    // - S while moving forward (> 0.5 m/s) -> brakes to a halt.
    // - S once stopped (<= 0.5 m/s) -> engages reverse gear immediately.
    let engine = 0;
    let brake = 0;
    this.isBraking = false;
    this.isReversing = false;
    this.isHandbraking = controls.handbrake > 0.01;
    this.isDriving = false;

    const driveWheels = spec.wheels.filter((w) => w.drive).length || 1;

    if (controls.throttle > 0.01) {
      if (vForward < -0.5) {
        brake = controls.throttle;
        this.isBraking = true;
      } else {
        // Unlimited top speed: pure engine torque with no artificial cutoff
        engine = (spec.engineForce * this.engineBoost * controls.throttle) / driveWheels;
        this.isDriving = true;
      }
    } else if (controls.brake > 0.01) {
      if (vForward > 0.5) {
        // Moving forward: apply brakes to slow to a halt
        brake = controls.brake;
        this.isBraking = true;
      } else {
        // Stopped or already moving backward: engage reverse gear immediately!
        if (vForward > 0.02) {
          // Kill tiny forward creep so reverse engages crisply
          this.body.setLinvel(
            { x: vel.x - fwd.x * vForward, y: vel.y, z: vel.z - fwd.z * vForward },
            true,
          );
        }
        const minReverse = spec.mass * 4.5;
        const revForce = Math.max(spec.reverseForce * 1.5, minReverse);
        engine = (-revForce * controls.brake) / driveWheels;
        this.isReversing = true;
        this.isDriving = true;
      }
    }

    // Clamp braking so it can never exceed the claimed deceleration, and fade
    // it out near zero speed so the car settles instead of juddering.
    const maxBrakeForce = spec.brakeDecel * spec.mass;
    const brakeFade = THREE.MathUtils.clamp(speedAbs / 1.2, 0, 1);
    const brakeImpulsePerWheel = this.isBraking
      ? (maxBrakeForce * brake * brakeFade) / spec.wheels.length / 60
      : 0;

    // ---- Push it all into the wheels --------------------------------------
    // Dynamic drift: handbrake OR hard cornering at speed loosens rear lateral grip
    const hardCornerDrift = speedAbs > 9 && Math.abs(controls.steer) > 0.65 && this.isDriving;
    for (let i = 0; i < spec.wheels.length; i++) {
      const w = spec.wheels[i];

      if (w.steer) {
        const isLeft = w.mount[0] < 0;
        const extra = isLeft ? this.ackermannInner : -this.ackermannInner;
        controller.setWheelSteering(i, this.steerAngle + extra);
      } else {
        controller.setWheelSteering(i, 0);
      }

      controller.setWheelEngineForce(i, w.drive ? engine : 0);

      let brakeThisWheel = brakeImpulsePerWheel;
      const handbraking = w.handbrake && controls.handbrake > 0.01;
      if (handbraking) {
        // Handbrake locks the rears hard: this is what lets the back step out.
        brakeThisWheel = Math.max(
          brakeThisWheel,
          (spec.handbrakeForce * controls.handbrake) / 60,
        );
      }
      controller.setWheelBrake(i, brakeThisWheel);

      // Locking the rears or throwing into a fast turn cuts rear lateral grip for drifting
      const isRear = w.mount[2] < 0;
      const rearSlipFactor = handbraking ? 0.22 : (isRear && hardCornerDrift ? 0.42 : 1.0);
      controller.setWheelSideFrictionStiffness(
        i,
        spec.sideFrictionStiffness * rearSlipFactor,
      );
    }

    // ---- Coast-to-stop engine braking (grounded) vs pure gravity (airborne) --
    // When not accelerating/braking on ground, engine compression + rolling friction
    // brings the car to a natural stop. When airborne (falling from height), only
    // gravity acts on the chassis — no artificial ground drag!
    if (this.groundedFraction > 0.1) {
      if (!this.isDriving && !this.isBraking) {
        if (speedAbs < 0.35 && Math.abs(vLateral) < 0.35) {
          // Settle cleanly to a complete stop at rest
          this.body.setLinvel({ x: 0, y: vel.y, z: 0 }, true);
        } else {
          const coastBrake = -vForward * spec.mass * 1.15 * dt;
          this.body.applyImpulse({ x: fwd.x * coastBrake, y: 0, z: fwd.z * coastBrake }, true);
        }
      } else {
        // Minimal realistic air drag while accelerating so speed can climb freely
        const tinyAirDrag = -0.04 * vForward * speedAbs * dt;
        this.body.applyImpulse({ x: fwd.x * tinyAirDrag, y: 0, z: fwd.z * tinyAirDrag }, true);
      }

      // Responsive yaw turn assist + drift yaw when steering on ground
      if (Math.abs(controls.steer) > 0.08 && speedAbs > 1.8) {
        const yawStrength = hardCornerDrift || this.isHandbraking ? 2.35 : 1.35;
        const yawTorque = controls.steer * Math.sign(vForward || 1) * spec.mass * yawStrength * dt;
        this.body.applyTorqueImpulse({ x: 0, y: yawTorque, z: 0 }, true);
      }

      // Light lateral scrub only when not actively drifting
      const scrubFactor = this.isHandbraking || hardCornerDrift ? 0.22 : 0.72;
      if (Math.abs(vLateral) > 0.5) {
        const scrub = -vLateral * spec.mass * scrubFactor * dt;
        this.body.applyImpulse({ x: right.x * scrub, y: 0, z: right.z * scrub }, true);
      }

      // ---- Touchdown ---------------------------------------------------------
      // The springs take the vertical hit, and their stiffness and travel are
      // already per-vehicle, so a bus squats onto its bump stops where a
      // supercar barely moves. What is added here is the rotational follow-on:
      // the nose is still descending when the front wheels catch, so the car
      // pitches down over them and then settles.
      //
      // This is an authored response, not a force: it sets the angular
      // velocity directly, so the dip looks the same off the same jump whatever
      // the vehicle weighs. The weight difference on landing lives in the
      // suspension and in how loud the thud is, not here.
      if (this.justLanded && this.landingSpeed > 1.5) {
        const ang = this.body.angvel();
        const dip = THREE.MathUtils.clamp(this.landingSpeed * 0.16, 0, 1.6);
        this.body.setAngvel({ x: ang.x + dip, y: ang.y, z: ang.z }, true);
      }
    } else {
      // ---- Airborne attitude -------------------------------------------------
      // Gravity is mass-independent: every vehicle falls at the same rate, and
      // Rapier already gives us that for free. What is NOT mass-independent is
      // how fast the car ROTATES, because angular acceleration is torque over
      // inertia, and the inertia tensor is built from the real kerb weight and
      // the chassis half-extents. So the moment below is left unscaled by mass
      // on purpose: a 380 kg rickshaw then pitches several times faster off the
      // same ramp than a 16 t bus, with no per-vehicle special case.
      const airSpeed = Math.hypot(vel.x, vel.y, vel.z);
      const q = 0.5 * AIR_DENSITY * airSpeed * airSpeed;
      const frontalArea = 4 * spec.half[0] * spec.half[1];
      // The aerodynamic centre sits above the centre of mass, which is what
      // noses a car over in flight. The offset is taken as a fraction of the
      // wheelbase rather than a fixed distance, so a bus is not over-rotated.
      const aeroArm = 0.14 * 2 * spec.half[2];
      // +X is nose-down for a chassis whose forward axis is +Z, and the sign
      // flips when the relative wind does.
      const pitchMoment = q * frontalArea * aeroArm * Math.sign(vForward || 1);

      // Damping at a fixed time constant rather than a fixed torque: the
      // rotation always settles in about the same time, so a light vehicle
      // cannot windmill and the integration stays stable at any weight.
      const ang = this.body.angvel();
      const dampX = (-ang.x * this.inertia.x) / AIR_ATTITUDE_TAU;
      const dampY = (-ang.y * this.inertia.y) / AIR_ATTITUDE_TAU;
      const dampZ = (-ang.z * this.inertia.z) / AIR_ATTITUDE_TAU;

      this.body.applyTorqueImpulse(
        {
          x: (pitchMoment + dampX) * dt,
          y: dampY * dt,
          z: dampZ * dt,
        },
        true,
      );
    }

    // ---- Let Rapier resolve suspension, tyres and contacts -----------------
    // Wheels only see static geometry, so a car never climbs a pedestrian.
    controller.updateVehicle(dt, undefined, VEHICLE_WHEEL_GROUPS);

    // ---- Crash detection from the solver's own answer ---------------------
    // A big single-step speed loss means we hit something solid.
    const lost = this.prevForwardSpeed - vForward;
    if (Math.abs(lost) > 2.6) {
      this.crashImpulse = Math.max(
        this.crashImpulse,
        THREE.MathUtils.clamp(Math.abs(lost) / 14, 0.2, 1.0),
      );
    }
    this.crashImpulse = Math.max(0, this.crashImpulse - dt * 2.6);
    this.prevForwardSpeed = vForward;
  }

  /** Visual wheel state, read after `step` so the meshes match the sim. */
  public wheelVisual(i: number): {
    suspension: number;
    steer: number;
    rotation: number;
    contact: boolean;
  } {
    const c = this.controller;
    return {
      suspension: c.wheelSuspensionLength(i) ?? this.spec.wheels[i].suspensionRest,
      steer: c.wheelSteering(i) ?? 0,
      rotation: c.wheelRotation(i) ?? 0,
      contact: c.wheelIsInContact(i),
    };
  }

  public dispose(physics: PhysicsWorld): void {
    physics.world.removeVehicleController(this.controller);
    physics.world.removeRigidBody(this.body);
  }
}

/** Sea-level air density, kg/m^3. */
const AIR_DENSITY = 1.225;

/**
 * Time constant for attitude damping in the air, seconds. Applied as
 * `-omega * I / TAU`, so the decay rate is the same for a rickshaw and a bus
 * and the integrator cannot be pushed unstable by the lightest vehicle.
 */
const AIR_ATTITUDE_TAU = 0.55;

/** Standard suspension values, shared so every vehicle feels consistent. */
export const DEFAULT_SUSPENSION = {
  suspensionStiffness: 42,
  suspensionCompression: 0.9,
  suspensionRelaxation: 0.55,
  maxSuspensionForce: 26000,
  maxSuspensionTravel: 0.22,
};
