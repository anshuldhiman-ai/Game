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
  /**
   * Top speed in m/s. Sets the drag curve: the aerodynamic coefficient is
   * solved so that full throttle balances drag plus the body's own linear
   * damping at this speed, so the car settles here instead of accelerating
   * without limit.
   */
  topSpeed: number;
  /** Maximum road-wheel angle at parking speed, radians. */
  maxSteer: number;
  /** How fast the road wheels can turn, radians/second. */
  steerRate: number;
  /** Peak deceleration under full braking, m/s^2. Real road cars: 9-11. */
  brakeDecel: number;
  /**
   * Anti-roll bar rate, N/m. An axle's bar only pushes back on the difference
   * in compression between its left and right wheels, so it adds roll
   * stiffness without stiffening the springs over one-wheel bumps. Roughly
   * 0.3-0.5 of the axle's wheel rate; 0 disables the bar.
   */
  antiRollStiffness: number;
  /**
   * Downforce at `topSpeed`, as a fraction of the vehicle's own weight. The
   * coefficient is derived as `downforce * mass * g / topSpeed^2`, so the
   * figure reads directly as "how much heavier the car is pressed down at
   * flat out". Road cars sit near 0; wings and diffusers earn a real number.
   */
  downforce: number;
  frictionSlip: number;
  sideFrictionStiffness: number;
  suspensionStiffness: number;
  suspensionCompression: number;
  suspensionRelaxation: number;
  maxSuspensionForce: number;
  maxSuspensionTravel: number;
  wheels: WheelSpec[];
  /** Optional flight physics mode for airplanes and helicopters. */
  flightMode?: 'plane' | 'helicopter';
}

/**
 * Global vehicle size multiplier — the fleet reads too small next to the
 * 1.83 m player, so every spec (and every GLB fit in VehicleBuilders) is
 * scaled by this. Geometry grows ×K; mass & force figures grow ×K³ so the
 * power-to-weight, top-speed balance and suspension loads stay identical.
 */
export const VEHICLE_SIZE_K = 1.3;
const K3 = VEHICLE_SIZE_K * VEHICLE_SIZE_K * VEHICLE_SIZE_K;

/** Deep-copies a spec with VEHICLE_SIZE_K applied (never mutates the input). */
export function scaleVehicleSpec(spec: VehicleSpec): VehicleSpec {
  const v3 = (a: [number, number, number]): [number, number, number] =>
    [a[0] * VEHICLE_SIZE_K, a[1] * VEHICLE_SIZE_K, a[2] * VEHICLE_SIZE_K];
  return {
    ...spec,
    half: v3(spec.half),
    colliderOffset: v3(spec.colliderOffset),
    centerOfMass: v3(spec.centerOfMass),
    mass: spec.mass * K3,
    engineForce: spec.engineForce * K3,
    handbrakeForce: spec.handbrakeForce * K3,
    reverseForce: spec.reverseForce * K3,
    maxSuspensionForce: spec.maxSuspensionForce * K3,
    antiRollStiffness: spec.antiRollStiffness * K3,
    maxSuspensionTravel: spec.maxSuspensionTravel * VEHICLE_SIZE_K,
    wheels: spec.wheels.map((w) => ({
      ...w,
      mount: v3(w.mount),
      radius: w.radius * VEHICLE_SIZE_K,
      suspensionRest: w.suspensionRest * VEHICLE_SIZE_K,
    })),
  };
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
  /** 0..1 aircraft climb / collective up (Space) */
  climb?: number;
  /** 0..1 aircraft dive / collective down (C / Ctrl) */
  dive?: number;
  /** True when a player is actively piloting this vehicle. */
  hasDriver?: boolean;
}

export interface VehiclePerformanceTuning {
  accelerationMps2: number;
  maxSpeedMps: number;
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
  /** Air time of the jump that just ended (set with `justLanded`). */
  public lastJumpAirTime = 0;
  /** Downward speed at the moment of touchdown, m/s. 0 when not landing. */
  public landingSpeed = 0;
  /** True for the single step on which a jump ends. */
  public justLanded = false;
  /** 0..1 severity of that landing, from `landingSpeed`. */
  public landingImpact = 0;

  /** Box inertia about the body axes, kg m^2. */
  private readonly inertia: { x: number; y: number; z: number };
  /** Quadratic drag coefficient, N per (m/s)^2. */
  private dragK: number;
  private readonly baseDragK: number;
  /** Downforce coefficient, N per (m/s)^2. */
  private downforceK: number;
  private readonly baseDownforceK: number;
  private tunedEngineForce: number | null = null;
  private performanceTuning: VehiclePerformanceTuning | null = null;
  /** Index pairs [left, right] of the axles the anti-roll bars act across. */
  private readonly axles: [number, number][];
  /** Z station of the front and rear aero centres, chassis-local. */
  private readonly aeroFront: number;
  private readonly aeroRear: number;
  /** Simulated engine RPM (900..7800) from wheel speed & gearbox. */
  public rpm = 900;
  /** Current gear ('R', 'N', or '1'..'6'). */
  public gear: string = '1';
  /** Lateral slip angle in radians. */
  public slipAngle = 0;
  /** 0..1 normalized rotor/propeller spin rate for aircraft. */
  public rotorSpeed = 0;

  public get hasPerformanceTuning(): boolean {
    return this.performanceTuning !== null;
  }

  private prevForwardSpeed = 0;
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpPoint = new THREE.Vector3();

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
      .setLinearDamping(LINEAR_DAMPING)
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

    // Both aero coefficients are calibrated at the spec's own top speed, so the
    // numbers in VehicleSpecs read as claims the physics then honours rather
    // than as free tuning knobs: the car settles at `topSpeed` under full
    // throttle, and presses down with `downforce` of its own weight at that
    // speed.
    //
    // The drag budget is what is left of the engine force once the body's own
    // linear damping is paid for. Damping is a real resisting force of about
    // `LINEAR_DAMPING * mass * v`, and at these speeds it is a large fraction
    // of the engine force (a quarter of it on the hatchback), so a curve drawn
    // against the engine force alone leaves every car topping out well short
    // of its claim.
    const dragBudget =
      spec.engineForce - LINEAR_DAMPING * spec.mass * spec.topSpeed;
    this.dragK = Math.max(0, dragBudget) / (spec.topSpeed * spec.topSpeed);
    this.downforceK =
      (spec.downforce * spec.mass * GRAVITY) / (spec.topSpeed * spec.topSpeed);
    this.baseDragK = this.dragK;
    this.baseDownforceK = this.downforceK;

    // Axle pairs for the anti-roll bars: two wheels at the same station along
    // Z on opposite sides. A three-wheeler's single front wheel has no partner
    // and is left out, which is correct — there is nothing to twist against.
    this.axles = [];
    spec.wheels.forEach((w, i) => {
      if (w.mount[0] >= 0) return;
      const j = spec.wheels.findIndex(
        (o, k) => k !== i && o.mount[0] > 0 && Math.abs(o.mount[2] - w.mount[2]) < 1e-6,
      );
      if (j >= 0) this.axles.push([i, j]);
    });

    // Aero centres, at the outermost axle stations. Downforce is shared between
    // these two points, so the split is what sets the front/rear aero balance.
    const stations = spec.wheels.map((w) => w.mount[2]);
    this.aeroFront = Math.max(...stations);
    this.aeroRear = Math.min(...stations);

    this.body = world.createRigidBody(bodyDesc);

    // The chassis box must not touch the road. The origin sits one suspension
    // rest length plus one tyre radius above the ground, so a box centred on
    // it would drag its belly along the tarmac and its friction would fight
    // the engine — the car would accelerate, slow and then roll backwards.
    // Derive the collider height so the lowest face always clears the road.
    const groundOffset = Math.max(
      ...spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1]),
    );
    const clearance = Math.max(
      spec.maxSuspensionTravel + 0.08,
      Math.min(0.42, Math.max(0.18, groundOffset * 0.48)),
    );
    const colliderY = clearance + spec.half[1] - groundOffset;

    const colDesc = RAPIER.ColliderDesc.cuboid(spec.half[0], spec.half[1], spec.half[2])
      .setFriction(0.15) // the tyres carry the real grip; keep belly slick so cars never snag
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

  public setPerformanceTuning(tuning: VehiclePerformanceTuning | null): void {
    if (!tuning) {
      if (!this.performanceTuning) return;
      this.performanceTuning = null;
      this.tunedEngineForce = null;
      this.dragK = this.baseDragK;
      this.downforceK = this.baseDownforceK;
      return;
    }

    if (
      !Number.isFinite(tuning.accelerationMps2) ||
      tuning.accelerationMps2 < 0 ||
      !Number.isFinite(tuning.maxSpeedMps) ||
      tuning.maxSpeedMps <= 0
    ) {
      throw new RangeError('Vehicle performance tuning must use finite, non-negative acceleration and positive speed.');
    }

    if (
      this.performanceTuning?.accelerationMps2 === tuning.accelerationMps2 &&
      this.performanceTuning.maxSpeedMps === tuning.maxSpeedMps
    ) {
      return;
    }

    this.performanceTuning = { ...tuning };
    const bodyMass = this.body.mass();
    if (bodyMass <= 0) {
      throw new Error('Cannot apply performance tuning to a vehicle without positive Rapier mass.');
    }
    this.tunedEngineForce = bodyMass * tuning.accelerationMps2;
    const dragBudget =
      this.tunedEngineForce - LINEAR_DAMPING * bodyMass * tuning.maxSpeedMps;
    this.dragK = Math.max(0, dragBudget) / (tuning.maxSpeedMps * tuning.maxSpeedMps);
    this.downforceK =
      (0.45 * bodyMass * GRAVITY) / (tuning.maxSpeedMps * tuning.maxSpeedMps);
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

  /** Applies a realistic front-axle suspension hop when driving over a person/bump. */
  public applyPedestrianBump(): void {
    const bump = this.spec.mass * 1.35;
    this.applyWheelImpulse(0, bump);
    if (this.spec.wheels.length > 1) {
      this.applyWheelImpulse(1, bump * 0.65);
    }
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
    this.slipAngle = Math.atan2(vLateral, Math.max(1.0, Math.abs(vForward)));

    // ---- Ground contact ----------------------------------------------------
    let grounded = 0;
    for (let i = 0; i < spec.wheels.length; i++) {
      if (controller.wheelIsInContact(i)) grounded++;
    }
    this.groundedFraction = spec.wheels.length ? grounded / spec.wheels.length : 0;

    // Detect a rollover so the chassis can be auto-righted.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQuat);
    this.flipped = up.y < 0.25;

    // ---- Normal load -------------------------------------------------------
    // What the tyres are really carrying: the suspension forces summed over the
    // wheels that are down. On a slope this comes out as `m g cos(theta)`
    // without anyone writing that formula, and downforce adds to it, which is
    // what makes the low-speed lock below behave correctly on both. Read from
    // the previous step's solve, which is the only value available this early.
    let normalLoad = 0;
    for (let i = 0; i < spec.wheels.length; i++) {
      if (controller.wheelIsInContact(i)) normalLoad += controller.wheelSuspensionForce(i) ?? 0;
    }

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
      this.lastJumpAirTime = wasJumping ? this.airTime : 0;
      this.airTime = 0;
      this.landingSpeed = wasJumping ? Math.max(0, -vel.y) : 0;
      this.landingImpact = THREE.MathUtils.clamp(this.landingSpeed / 14, 0, 1);
      this.justLanded = wasJumping;
    }

    // ---- Counter-steer assist (§6) + Ackermann geometry (§4C) -------------
    const speedAbs = Math.abs(vForward);
    const speedFactor =
      spec.flightMode === 'plane'
        ? THREE.MathUtils.lerp(1.0, 0.35, THREE.MathUtils.clamp(speedAbs / 35, 0, 1))
        : THREE.MathUtils.lerp(1.0, 0.72, THREE.MathUtils.clamp(speedAbs / 42, 0, 1));
    const maxSteer = Math.min(0.84, spec.maxSteer * 1.85) * speedFactor;
    const counterSteer =
      this.groundedFraction > 0.1 && Math.abs(vLateral) > 1.8 && Math.abs(controls.steer) < 0.25
        ? THREE.MathUtils.clamp(-vLateral * 0.065 * Math.sign(vForward || 1), -0.28, 0.28)
        : 0;
    const targetSteer = THREE.MathUtils.clamp(controls.steer, -1, 1) * maxSteer + counterSteer;
    const rateMult = Math.abs(controls.steer) < 0.05 ? 3.4 : 2.9;
    const maxDelta = spec.steerRate * rateMult * dt * (this.groundedFraction > 0.1 ? 1 : 0.45);
    this.steerAngle += THREE.MathUtils.clamp(targetSteer - this.steerAngle, -maxDelta, maxDelta);

    // Ackermann geometry (§4C): exact inner/outer front wheel angles from wheelbase & track.
    const front = this.ackermannAngles(this.steerAngle);

    // ---- 6-Speed Automatic Gearbox & Engine RPM (§4A) ---------------------
    if (this.isReversing) {
      this.gear = 'R';
      this.rpm = Math.min(7200, 1100 + speedAbs * 260);
    } else {
      const gearThresholds = [0, 11, 20, 31, 44, 60];
      let g = 1;
      for (let i = 1; i < gearThresholds.length; i++) {
        if (speedAbs >= gearThresholds[i]) g = i + 1;
      }
      this.gear = String(g);
      const low = gearThresholds[g - 1];
      const high = gearThresholds[g] ?? 84;
      const ratio = THREE.MathUtils.clamp((speedAbs - low) / Math.max(6, high - low), 0, 1);
      this.rpm = Math.round(THREE.MathUtils.lerp(1400, 7600, ratio) + (this.isDriving ? 500 : 0));
    }

    // ---- Throttle / brake / reverse ---------------------------------------
    // Clean state machine:
    // - W while reversing -> brakes first, then accelerates forward.
    // - S while moving forward (> 0.5 m/s) -> brakes to a halt.
    // - S once stopped (<= 0.5 m/s) -> engages reverse gear immediately.
    let engine = 0;
    let brake = 0;
    let tunedAcceleration = 0;
    this.isBraking = false;
    this.isReversing = false;
    this.isHandbraking = controls.handbrake > 0.01;
    this.isDriving = false;

    const driveWheels = spec.wheels.filter((w) => w.drive).length || 1;

    if (spec.flightMode === 'helicopter' && spec.label !== 'Garuda Bulldozer') {
      // Helicopter skids/wheels only brake when parked or settling; cyclic thrust handles movement.
      if (!controls.hasDriver || (this.groundedFraction > 0.1 && this.rotorSpeed < 0.35)) {
        brake = 1;
        this.isBraking = true;
      }
    } else if (controls.throttle > 0.01) {
      if (vForward < -0.5) {
        brake = controls.throttle;
        this.isBraking = true;
      } else {
        if (this.performanceTuning) {
          tunedAcceleration = this.performanceTuning.accelerationMps2 * controls.throttle;
        } else {
          engine = (spec.engineForce * this.engineBoost * controls.throttle) / driveWheels;
        }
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
        const minReverse = spec.mass * 12.5;
        const revForce = Math.max(spec.reverseForce * 3.2, minReverse);
        if (this.performanceTuning) {
          tunedAcceleration = -this.performanceTuning.accelerationMps2 * 0.75 * controls.brake;
        }
        engine = (-revForce * controls.brake) / driveWheels;
        this.isReversing = true;
        this.isDriving = true;
      }
    }

    if (tunedAcceleration !== 0) {
      const horizontalForwardLength = Math.hypot(fwd.x, fwd.z) || 1;
      const thrustImpulse =
        (this.body.mass() * tunedAcceleration * this.engineBoost * dt) /
        horizontalForwardLength;
      this.body.applyImpulse(
        { x: fwd.x * thrustImpulse, y: 0, z: fwd.z * thrustImpulse },
        true,
      );
    }

    // Clamp braking so it can never exceed the claimed deceleration, and fade
    // it out near zero speed so the car settles instead of juddering.
    const maxBrakeForce = spec.brakeDecel * spec.mass;
    const brakeFade = THREE.MathUtils.clamp(speedAbs / 1.2, 0, 1);
    const brakeImpulsePerWheel = this.isBraking
      ? (maxBrakeForce * brake * brakeFade) / spec.wheels.length / 60
      : 0;

    // ---- Low-speed stiction lock: how much grip is there to hold with? -----
    // Below LOCK_SPEED the tyre stops behaving like a sliding contact and
    // starts behaving like a stuck one. The hold may spend at most the friction
    // the tyres can actually supply — MU * normal load — and it is blended in
    // as the car slows rather than switched on at a threshold, so rolling to a
    // stop is continuous and nothing is ever snapped to zero.
    //
    // The budget is what keeps this honest: only as much velocity is removed in
    // a step as the friction could have removed, and the budget collapses with
    // the normal load, so a car with its wheels off the ground cannot use it as
    // grip. In practice the braked tyres themselves hold the car on a slope well
    // past atan(MU), so the budget is a safety cap rather than something you
    // feel when parked.
    //
    // It has to be spent on the *wheels* too. Rapier's controller drives the
    // chassis toward the speed of the wheel surfaces, so holding the chassis
    // alone is undone on the next step while the wheels are still turning —
    // which is exactly what a car in neutral on a hill does. Locking the wheels
    // is what parks it.
    const horiz = Math.hypot(vel.x, vel.z);
    const onIncline = Math.abs(fwd.y) > 0.05;
    const lockBlend = THREE.MathUtils.clamp((LOCK_SPEED - horiz) / LOCK_SPEED, 0, 1);
    const lockApplies =
      lockBlend > 0 && normalLoad > 0 && !this.isDriving && !this.isBraking && !onIncline;
    const lockImpulse = lockApplies ? MU_STATIC * normalLoad * dt * lockBlend : 0;
    // Split between locking the wheels and pulling the chassis, so the two
    // together never spend more than the friction the tyres actually have.
    const lockBrakeImpulse = lockImpulse * 0.5;
    const lockPullImpulse = lockImpulse * 0.5;
    /** Largest horizontal speed drop the hold may take in one step, m/s. */
    const lockDropBudget = lockPullImpulse / spec.mass;

    // ---- Push it all into the wheels --------------------------------------
    // Friction Circle (§3C): combined longitudinal + lateral demand scales grip
    // proportionally so 100% braking + 100% steering induces realistic understeer.
    const longDemand = this.isBraking ? brake : controls.throttle;
    const combinedDemand = Math.hypot(longDemand, Math.abs(controls.steer));
    const frictionCircleScale = combinedDemand > 1 ? 1 / combinedDemand : 1;

    // Dynamic drift physics:
    // 1. Sudden braking or handbrake while steering unloads the rear axle (weight transfer).
    // 2. High-speed sharp turns (>10 m/s, full lock) exceed rear lateral tire grip.
    const brakeDrift =
      !spec.flightMode &&
      (this.isBraking || this.isHandbraking) &&
      speedAbs > 7.5 &&
      Math.abs(controls.steer) > 0.18;
    const hardCornerDrift =
      !spec.flightMode && speedAbs > 10.5 && Math.abs(controls.steer) > 0.55;
    if ((brakeDrift || hardCornerDrift) && this.groundedFraction > 0.2) {
      const yawScale = brakeDrift ? 3.2 : 1.9;
      const steerDir = Math.sign(controls.steer) * Math.sign(vForward || 1);
      const kick =
        steerDir *
        this.inertia.y *
        yawScale *
        Math.min(1.2, speedAbs / 18) *
        Math.abs(controls.steer) *
        dt;
      this.body.applyTorqueImpulse({ x: 0, y: kick, z: 0 }, true);
    }
    for (let i = 0; i < spec.wheels.length; i++) {
      const w = spec.wheels[i];

      if (w.steer) {
        controller.setWheelSteering(i, w.mount[0] < 0 ? front.left : front.right);
      } else {
        controller.setWheelSteering(i, 0);
      }

      controller.setWheelEngineForce(i, w.drive ? engine : 0);
      controller.setWheelFrictionSlip(
        i,
        Math.max(spec.frictionSlip, this.performanceTuning ? 8 : 0) * frictionCircleScale,
      );

      let brakeThisWheel = brakeImpulsePerWheel;
      // The stiction lock, shared evenly across the wheels.
      if (lockBrakeImpulse > 0) {
        brakeThisWheel = Math.max(brakeThisWheel, lockBrakeImpulse / spec.wheels.length);
      }
      const handbraking = w.handbrake && controls.handbrake > 0.01;
      if (handbraking) {
        // Handbrake locks the rears hard: this is what lets the back step out.
        brakeThisWheel = Math.max(
          brakeThisWheel,
          (spec.handbrakeForce * controls.handbrake) / 60,
        );
      }
      controller.setWheelBrake(i, brakeThisWheel);

      // Locking the rears, sudden braking, or high-speed sharp turns break rear lateral grip
      // while front tyres retain bite so the driver can counter-steer and hold the drift.
      const isRear = w.mount[2] < 0;
      const rearSlipFactor =
        handbraking || (isRear && brakeDrift)
          ? 0.16
          : isRear && hardCornerDrift
            ? 0.26
            : !isRear && (brakeDrift || hardCornerDrift)
              ? 0.85
              : 1.0;
      controller.setWheelSideFrictionStiffness(
        i,
        Math.max(spec.sideFrictionStiffness, this.performanceTuning ? 2.2 : 0) *
          rearSlipFactor *
          frictionCircleScale,
      );
    }

    // ---- Aerodynamics (§5) -------------------------------------------------
    // Drag is quadratic in the full velocity vector, so it caps top speed
    // without an artificial cutoff: F_drag = -k |v| v.
    // Downforce presses the chassis down at the two aero centres, which loads
    // the springs and so raises the grip the tyres can find as speed rises.
    //
    // Both are scaled by how much of the car is on the ground, deliberately.
    // The airborne model below is gravity-only on purpose, and aerodynamic
    // force divides by mass — applying it in the air would make a 380 kg
    // rickshaw fall differently from a 16 t bus, and break the mass-independent
    // jump the airborne pass is built around.
    const airSpeed = Math.hypot(vel.x, vel.y, vel.z);
    const ground = this.groundedFraction;
    if ((ground > 0.01 || this.performanceTuning) && airSpeed > 0.5) {
      const maxSpeed = this.performanceTuning?.maxSpeedMps;
      const tunedDragK =
        maxSpeed && this.tunedEngineForce !== null
          ? Math.max(
              0,
              (this.tunedEngineForce * this.engineBoost -
                LINEAR_DAMPING * spec.mass * maxSpeed) /
                (maxSpeed * maxSpeed),
            )
          : this.dragK;
      const dragImpulse = -tunedDragK * airSpeed * dt;
      this.body.applyImpulse(
        { x: vel.x * dragImpulse, y: vel.y * dragImpulse, z: vel.z * dragImpulse },
        true,
      );

      // Applied on the centre-of-mass plane at the axle stations, so the only
      // moment they can make is pitch — which is exactly the front/rear split.
      const downImpulse =
        ground > 0.01 ? this.downforceK * airSpeed * airSpeed * dt * ground : 0;
      if (downImpulse > 0) {
        this.applyAeroImpulse(DOWNFORCE_FRONT_SHARE * downImpulse, this.aeroFront);
        this.applyAeroImpulse((1 - DOWNFORCE_FRONT_SHARE) * downImpulse, this.aeroRear);
      }
    }

    // ---- Coast-to-stop engine braking (grounded) vs pure gravity (airborne) --
    // When not accelerating/braking on ground, engine compression + rolling friction
    // brings the car to a natural stop. When airborne (falling from height), only
    // gravity acts on the chassis — no artificial ground drag!
    if (this.groundedFraction > 0.1) {
      if (!this.isDriving && !this.isBraking && !onIncline) {
        if (horiz > LOCK_SPEED) {
          const coastBrake = -vForward * spec.mass * 1.15 * dt;
          this.body.applyImpulse({ x: fwd.x * coastBrake, y: 0, z: fwd.z * coastBrake }, true);
        } else {
          // Hold the horizontal velocity down *before* the controller runs,
          // which is where the old hard threshold did it: Rapier reads this
          // velocity to decide the contact state, so holding it here is what
          // stops a parked car's suspension hunting. Budgeted like everything
          // else, so the rate it can shed speed at is never more than the tyres
          // could actually provide.
          const cur = this.body.linvel();
          const h = Math.hypot(cur.x, cur.z);
          const drop = Math.min(h * lockBlend, lockDropBudget);
          const keep = h > 1e-6 ? Math.max(0, (h - drop) / h) : 0;
          this.body.setLinvel({ x: cur.x * keep, y: cur.y, z: cur.z * keep }, true);
        }
      }

      // Responsive yaw turn assist + drift yaw when steering on ground
      if (spec.flightMode !== 'helicopter' && Math.abs(controls.steer) > 0.08 && speedAbs > 1.5) {
        const yawStrength = hardCornerDrift || this.isHandbraking ? 2.85 : 1.95;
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
      if (!spec.flightMode && this.justLanded && this.landingSpeed > 1.5) {
        const ang = this.body.angvel();
        const dip = THREE.MathUtils.clamp(this.landingSpeed * 0.16, 0, 1.6);
        this.body.setAngvel({ x: ang.x + dip, y: ang.y, z: ang.z }, true);
      }
    } else if (!spec.flightMode) {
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

    // ---- Aircraft aerodynamics & rotor lift --------------------------------
    if (spec.flightMode === 'plane') {
      this.stepPlaneFlight(dt, controls, fwd, right, up, vel, vForward);
    } else if (spec.flightMode === 'helicopter') {
      this.stepHelicopterFlight(dt, controls, fwd, right, up, vel);
    }

    // ---- Let Rapier resolve suspension, tyres and contacts -----------------
    // Wheels only see static geometry, so a car never climbs a pedestrian.
    controller.updateVehicle(dt, undefined, VEHICLE_WHEEL_GROUPS);

    // ---- Stiction lock, applied last (§8.1) --------------------------------
    // This has to come *after* the controller. Rapier drives the chassis toward
    // the speed of the wheel surfaces, so a pull applied earlier is simply
    // re-accelerated away on the same step. Read the velocity that actually
    // exists now, and spend no more than the friction budget on it — the other
    // half of the same budget the wheel brake above is drawing on, so between
    // them the lock never conjures grip the tyres do not have.
    if (lockPullImpulse > 0) {
      // The wheels are braked above and the pre-controller hold has taken the
      // bulk of the motion; this is the cleanup of whatever the controller put
      // back. It has to be *after* the controller, because Rapier drives the
      // chassis toward the speed of the wheel surfaces and would simply
      // re-accelerate an earlier pull away. Spend the other half of the friction
      // budget on it, so between them the lock never conjures grip the tyres do
      // not have, and only on the horizontal component: the vertical one belongs
      // to the suspension, and writing it down would hold the car below its ride
      // height and load the springs with force that is not really there.
      const now = this.body.linvel();
      const speedNow = Math.hypot(now.x, now.z);
      if (speedNow > 1e-4) {
        const demand = spec.mass * speedNow;
        const scale = demand > lockPullImpulse ? lockPullImpulse / demand : 1;
        const pull = -spec.mass * scale;
        this.body.applyImpulse({ x: now.x * pull, y: 0, z: now.z * pull }, true);
      }
    }

    // ---- Anti-roll bars (§2) ----------------------------------------------
    // Read after the solver has run, so the travel is this step's. The impulse
    // lands on the next world.step(), which is one frame of latency and is how
    // everything fed to a solver at this stage behaves.
    //
    // A bar resists the *difference* between its two wheels, so it adds roll
    // stiffness without making the springs hard over a one-wheel bump, and it
    // moves load onto the outer wheel — which is what stops a car from lifting
    // an inside wheel and tipping.
    if (spec.antiRollStiffness > 0) {
      for (const [left, right] of this.axles) {
        const inL = controller.wheelIsInContact(left);
        const inR = controller.wheelIsInContact(right);
        if (!inL && !inR) continue;

        // A wheel with no ground under it has no compression to offer the bar,
        // so it counts as fully extended. Both ends still get their impulse:
        // equal and opposite means the pair makes a pure roll moment and adds
        // no net lift to the car.
        const force =
          spec.antiRollStiffness *
          ((inL ? this.wheelCompression(left) : 0) - (inR ? this.wheelCompression(right) : 0));
        const bounded = THREE.MathUtils.clamp(force, -spec.maxSuspensionForce, spec.maxSuspensionForce);
        if (Math.abs(bounded) < 1) continue;

        // Up on the more compressed side, down on the less compressed one: the
        // pair of forces that opposes the roll.
        this.applyWheelImpulse(left, bounded * dt);
        this.applyWheelImpulse(right, -bounded * dt);
      }
    }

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

  /**
   * Apply local-axis pitch/roll attitude PD control and world-Y yaw rate control
   * so aircraft behave identically at any compass heading (0..360°).
   */
  private applyAircraftAttitudeTorque(
    dt: number,
    mass: number,
    fwd: THREE.Vector3,
    right: THREE.Vector3,
    up: THREE.Vector3,
    targetFwdY: number,
    targetRightY: number,
    targetYawRate: number,
    kpPitch: number,
    kdPitch: number,
    kpRoll: number,
    kdRoll: number,
    kdYaw: number,
  ): void {
    const ang = this.body.angvel();
    const angPitch = ang.x * right.x + ang.y * right.y + ang.z * right.z;
    const angRoll = ang.x * fwd.x + ang.y * fwd.y + ang.z * fwd.z;

    const pitchError = targetFwdY - fwd.y;
    const rollError = up.y >= 0 ? targetRightY - right.y : -Math.sign(right.y || 1) * 1.2;

    // +right torque pitches nose down, +fwd torque rolls +X (left) side up
    const localPitchTorque = -pitchError * mass * kpPitch - angPitch * mass * kdPitch;
    const localRollTorque = rollError * mass * kpRoll - angRoll * mass * kdRoll;
    const yawTorqueWorldY = (targetYawRate - ang.y) * mass * kdYaw;

    this.body.applyTorqueImpulse(
      {
        x: (right.x * localPitchTorque + fwd.x * localRollTorque) * dt,
        y: (right.y * localPitchTorque + fwd.y * localRollTorque + yawTorqueWorldY) * dt,
        z: (right.z * localPitchTorque + fwd.z * localRollTorque) * dt,
      },
      true,
    );
  }

  private stepPlaneFlight(
    dt: number,
    controls: VehicleControls,
    fwd: THREE.Vector3,
    right: THREE.Vector3,
    up: THREE.Vector3,
    vel: { x: number; y: number; z: number },
    vForward: number,
  ): void {
    const spec = this.spec;
    const mass = spec.mass;
    const pos = this.body.translation();
    const climb = controls.climb ?? 0;
    const dive = controls.dive ?? 0;
    const airborne = this.groundedFraction < 0.25;

    // Responsive jet turbine spool: startup -> idle -> throttle/afterburner -> shutdown
    const targetSpin = controls.hasDriver
      ? THREE.MathUtils.clamp(
          0.42 + controls.throttle * 0.42 + (airborne ? 0.12 : 0) + (this.engineBoost > 1 ? 0.15 : 0),
          0.42,
          1.0,
        )
      : 0;
    const spinRate = controls.hasDriver ? (targetSpin > this.rotorSpeed ? 1.4 : 0.8) : 0.4;
    this.rotorSpeed = THREE.MathUtils.lerp(this.rotorSpeed, targetSpin, Math.min(1, dt * spinRate));

    // Jet forward thrust, airbrake & induced turn drag
    const maxAirSpeed = spec.topSpeed * (this.engineBoost > 1 ? 1.38 : 1);
    if (controls.throttle > 0.01 && vForward < maxAirSpeed) {
      const thrust =
        spec.engineForce *
        this.engineBoost *
        controls.throttle *
        (airborne ? 1.45 : 0.85) *
        dt;
      this.body.applyImpulse({ x: fwd.x * thrust, y: fwd.y * thrust, z: fwd.z * thrust }, true);
    } else if (airborne) {
      if (controls.brake > 0.01 && vForward > 10) {
        const airBrake = -mass * 18 * controls.brake * dt;
        this.body.applyImpulse({ x: fwd.x * airBrake, y: fwd.y * airBrake, z: fwd.z * airBrake }, true);
      } else if (vForward > 6) {
        // Parasitic + induced drag in turns
        const bankSq = right.y * right.y;
        const dragAccel = -vForward * (0.08 + 0.35 * bankSq);
        this.body.applyImpulse(
          { x: fwd.x * mass * dragAccel * dt, y: fwd.y * mass * dragAccel * dt, z: fwd.z * mass * dragAccel * dt },
          true,
        );
      }
    }

    // True aerodynamic lift proportional to vForward^2; 500 m flight ceiling
    const ceilingFade = pos.y > 475 ? THREE.MathUtils.clamp(1 - (pos.y - 475) / 25, 0, 1) : 1;
    const stallSpeed = 12;
    const cruiseSpeed = 18;
    const speedRatio = Math.max(0, vForward) / cruiseSpeed;
    const baseLiftFactor = Math.min(speedRatio * speedRatio, 1.08);
    const aoaAuthority = THREE.MathUtils.clamp(vForward / stallSpeed, 0, 1);
    const aoaBonus = (climb - dive) * 0.52 * aoaAuthority;
    const totalLiftFactor = Math.max(0, Math.min(baseLiftFactor + aoaBonus, 1.42));
    const liftMag = mass * GRAVITY * totalLiftFactor * ceilingFade;

    if (airborne) {
      this.body.applyImpulse(
        { x: up.x * liftMag * dt, y: up.y * liftMag * dt, z: up.z * liftMag * dt },
        true,
      );
      if (vForward >= stallSpeed && climb < 0.05 && dive < 0.05) {
        const vertDamp = -vel.y * mass * 1.15 * dt;
        this.body.applyImpulse({ x: 0, y: vertDamp, z: 0 }, true);
      }
    } else if (vForward > stallSpeed && (climb > 0.05 || vForward > 22)) {
      // Smooth runway rotation & natural wing un-stick above Vr
      const groundLift = climb > 0.05 ? liftMag : Math.min(liftMag, mass * GRAVITY * 1.06);
      this.body.applyImpulse(
        { x: up.x * groundLift * dt, y: up.y * groundLift * dt, z: up.z * groundLift * dt },
        true,
      );
    }

    // Touchdown landing gear damping: absorb vertical sink smoothly without bouncing
    if (!airborne && this.justLanded && vel.y < -0.5) {
      this.body.applyImpulse({ x: 0, y: -vel.y * mass * 0.45, z: 0 }, true);
    }

    // Flight attitude, coordinated banking, landing flare & touchdown leveling
    if (airborne) {
      let targetFwdY =
        vForward < stallSpeed
          ? -0.25
          : climb > 0.05 || dive > 0.05
            ? THREE.MathUtils.clamp((climb - dive) * 0.48, -0.45, 0.5)
            : vForward > 35 && controls.throttle > 0.01
              ? 0.025
              : -0.04; // gentle glide slope when throttle cut
      // Automatic landing flare near runway when descending gently
      if (pos.y < 9 && vel.y < -1.2 && dive < 0.05 && vForward >= stallSpeed) {
        targetFwdY = Math.max(targetFwdY, 0.07);
      }
      const targetRightY = -controls.steer * 0.52; // ~31° coordinated bank; auto-levels when released
      const targetYawRate = controls.steer * 1.35 - right.y * 0.35;

      this.applyAircraftAttitudeTorque(
        dt,
        mass,
        fwd,
        right,
        up,
        targetFwdY,
        targetRightY,
        targetYawRate,
        24,
        5.5,
        26,
        6.0,
        6.5,
      );

      // Strong lateral slip damping so turns carve cleanly instead of sliding sideways
      const vLat = vel.x * right.x + vel.y * right.y + vel.z * right.z;
      const latDamp = -vLat * mass * 3.4 * dt;
      this.body.applyImpulse({ x: right.x * latDamp, y: right.y * latDamp, z: right.z * latDamp }, true);
    } else if (vForward > 12 && climb > 0.05) {
      // Safe takeoff pitch rotation (~11°) without tail-strike
      this.applyAircraftAttitudeTorque(
        dt,
        mass,
        fwd,
        right,
        up,
        0.19,
        0,
        controls.steer * 0.75,
        22,
        6.0,
        28,
        7.0,
        5.0,
      );
    } else {
      // On runway / touchdown: level pitch and wings cleanly so landing gear absorbs impact
      const ang = this.body.angvel();
      this.applyAircraftAttitudeTorque(
        dt,
        mass,
        fwd,
        right,
        up,
        0,
        0,
        ang.y, // leave ground yaw to nosewheel steering
        28,
        7.5,
        32,
        8.5,
        0,
      );
    }
  }

  private stepHelicopterFlight(
    dt: number,
    controls: VehicleControls,
    fwd: THREE.Vector3,
    right: THREE.Vector3,
    up: THREE.Vector3,
    vel: { x: number; y: number; z: number },
  ): void {
    const spec = this.spec;
    const mass = spec.mass;
    const pos = this.body.translation();
    const climb = controls.climb ?? 0;
    const dive = controls.dive ?? 0;
    const airborne = this.groundedFraction < 0.25;

    // Parked helicopters with spun-down rotors must stay settled on their
    // skids instead of bouncing if a nearby vehicle wakes up their rigid body.
    if (!controls.hasDriver && this.rotorSpeed < 0.05 && this.groundedFraction > 0) {
      if (vel.y > 0.15) {
        this.body.setLinvel({ x: vel.x * 0.6, y: 0, z: vel.z * 0.6 }, true);
      }
      const ang = this.body.angvel();
      if (Math.abs(ang.x) + Math.abs(ang.z) > 0.1) {
        this.body.setAngvel({ x: ang.x * 0.3, y: ang.y * 0.5, z: ang.z * 0.3 }, true);
      }
    }

    // Responsive rotor spool: starting -> idle -> climb/accel -> slowing -> shutdown
    const driveInput = Math.max(controls.throttle, controls.brake);
    let targetRotor = 0;
    if (controls.hasDriver) {
      if (climb > 0.05 || airborne || driveInput > 0.05) {
        targetRotor = THREE.MathUtils.clamp(
          0.68 + climb * 0.24 + driveInput * 0.14 + (this.engineBoost > 1 ? 0.12 : 0) - dive * 0.2,
          0.45,
          1.0,
        );
      } else {
        targetRotor = 0.42; // Engine started & idling on ground
      }
    }
    const spoolRate = controls.hasDriver
      ? targetRotor > this.rotorSpeed
        ? (climb > 0.05 ? 1.8 : 0.95)
        : 0.75
      : 0.35;
    this.rotorSpeed = THREE.MathUtils.lerp(this.rotorSpeed, targetRotor, Math.min(1, dt * spoolRate));

    const liftPower = THREE.MathUtils.clamp((this.rotorSpeed - 0.15) / 0.55, 0, 1);
    const ceilingFade = pos.y > 475 ? THREE.MathUtils.clamp(1 - (pos.y - 475) / 25, 0, 1) : 1;

    // Collective lift along tilted `up` vector; gravity (-9.81) always acts naturally
    let collectiveThrust = 0;
    if (climb > 0.05) {
      collectiveThrust = mass * (GRAVITY + 13.5 * climb) * this.rotorSpeed * ceilingFade;
    } else if (dive > 0.05) {
      collectiveThrust = mass * GRAVITY * 0.35 * this.rotorSpeed * ceilingFade;
    } else if (controls.hasDriver && this.rotorSpeed > 0.78) {
      collectiveThrust = mass * GRAVITY * 0.99 * ceilingFade;
      if (up.y > 0.94) {
        this.body.applyImpulse({ x: 0, y: -vel.y * mass * 1.4 * dt, z: 0 }, true);
      }
    }

    if (collectiveThrust > 0.01) {
      this.body.applyImpulse(
        {
          x: up.x * collectiveThrust * dt,
          y: up.y * collectiveThrust * dt,
          z: up.z * collectiveThrust * dt,
        },
        true,
      );
    }

    // Cyclic horizontal flight (W/S forward/back along world-horizontal heading + Shift dash)
    const driveCmd = controls.throttle - controls.brake;
    const boostMult = this.engineBoost > 1 ? 1.55 : 1.0;
    if (airborne && liftPower > 0.35) {
      const fwdFlat = new THREE.Vector3(fwd.x, 0, fwd.z);
      if (fwdFlat.lengthSq() > 1e-4) fwdFlat.normalize();
      const rightFlat = new THREE.Vector3(right.x, 0, right.z);
      if (rightFlat.lengthSq() > 1e-4) rightFlat.normalize();

      if (Math.abs(driveCmd) > 0.01) {
        const horizThrust = driveCmd * mass * 24 * boostMult * liftPower * dt;
        this.body.applyImpulse({ x: fwdFlat.x * horizThrust, y: 0, z: fwdFlat.z * horizThrust }, true);
      }

      // Horizontal air drag + lateral stabilization (settles smoothly into hover when W/S released)
      const vFwdFlat = vel.x * fwdFlat.x + vel.z * fwdFlat.z;
      const vSideFlat = vel.x * rightFlat.x + vel.z * rightFlat.z;
      const fwdDragRate = Math.abs(driveCmd) > 0.05 ? 0.5 : 1.25;
      const dragFwd = -vFwdFlat * mass * fwdDragRate * dt;
      const dragSide = -vSideFlat * mass * 2.4 * dt;
      this.body.applyImpulse(
        {
          x: fwdFlat.x * dragFwd + rightFlat.x * dragSide,
          y: 0,
          z: fwdFlat.z * dragFwd + rightFlat.z * dragSide,
        },
        true,
      );
    }

    // Strong attitude stabilization (always active, even on ground or unmanned, so it never tips over)
    const targetFwdY = airborne ? -driveCmd * (this.engineBoost > 1 ? 0.3 : 0.26) : 0; // ~15° pitch tilt
    const targetRightY = airborne ? -controls.steer * 0.21 : 0; // ~12° roll bank into turns
    const targetYawRate = liftPower > 0.2 ? controls.steer * (airborne ? 2.0 : 0.9) * liftPower : 0;

    this.applyAircraftAttitudeTorque(
      dt,
      mass,
      fwd,
      right,
      up,
      targetFwdY,
      targetRightY,
      targetYawRate,
      airborne ? 30 : 36,
      airborne ? 6.5 : 8.5,
      airborne ? 30 : 36,
      airborne ? 6.5 : 8.5,
      airborne ? 7.5 : 6.0,
    );
  }

  private ackermannAngles(steer: number): { left: number; right: number } {
    if (Math.abs(steer) < 1e-4) return { left: 0, right: 0 };
    const wheels = this.spec.wheels;
    const steered = wheels.filter((w) => w.steer);
    if (steered.length < 2) return { left: steer, right: steer };

    const frontZ = steered[0].mount[2];
    const rearZ = wheels.find((w) => !w.steer)?.mount[2] ?? -frontZ;
    const L = Math.max(1.2, Math.abs(frontZ - rearZ));
    const W = Math.max(0.8, Math.abs(steered[1].mount[0] - steered[0].mount[0]));
    const R = L / Math.tan(Math.abs(steer));
    const inner = Math.atan(L / Math.max(0.4, R - W * 0.5));
    const outer = Math.atan(L / (R + W * 0.5));
    const s = Math.sign(steer);
    // +steer turns left (+X is left? In Three.js +Z forward, +Y steer turns left (+X))
    return steer > 0 ? { left: s * inner, right: s * outer } : { left: s * outer, right: s * inner };
  }

  /**
   * How far this wheel's suspension is compressed from its rest length, in
   * metres. Zero means fully extended — including when the wheel is in the air.
   */
  private wheelCompression(i: number): number {
    const len = this.controller.wheelSuspensionLength(i);
    if (len === null || len === undefined) return 0;
    return THREE.MathUtils.clamp(
      this.spec.wheels[i].suspensionRest - len,
      0,
      this.spec.maxSuspensionTravel,
    );
  }

  /**
   * Apply a vertical impulse to the chassis at one wheel's current position.
   * Applying it below the centre of mass is the whole point: the moment arm is
   * what turns these forces into pitch and roll instead of a pure lift.
   */
  private applyWheelImpulse(i: number, upImpulse: number): void {
    if (upImpulse === 0) return;
    const w = this.spec.wheels[i];
    const len = this.controller.wheelSuspensionLength(i) ?? w.suspensionRest;
    const t = this.body.translation();
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    this.tmpPoint
      .set(w.mount[0], w.mount[1] - len, w.mount[2])
      .applyQuaternion(this.tmpQuat);
    this.tmpPoint.x += t.x;
    this.tmpPoint.y += t.y;
    this.tmpPoint.z += t.z;
    this.body.applyImpulseAtPoint({ x: 0, y: upImpulse, z: 0 }, this.tmpPoint, true);
  }

  /**
   * Downforce onto one aero centre. Taken on the centre-of-mass plane at the
   * given chassis-local Z, so it loads the car without making a roll moment.
   */
  private applyAeroImpulse(downImpulse: number, localZ: number): void {
    if (downImpulse <= 0) return;
    const t = this.body.translation();
    const r = this.body.rotation();
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    this.tmpPoint.set(0, this.spec.centerOfMass[1], localZ).applyQuaternion(this.tmpQuat);
    this.tmpPoint.x += t.x;
    this.tmpPoint.y += t.y;
    this.tmpPoint.z += t.z;
    this.body.applyImpulseAtPoint({ x: 0, y: -downImpulse, z: 0 }, this.tmpPoint, true);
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

/** Gravitational acceleration, m/s^2. Matches the world built in PhysicsWorld. */
const GRAVITY = 9.81;

/**
 * Linear damping on the chassis body. Named because the drag curve has to
 * account for it: Rapier applies damping as `v *= 1/(1 + d*dt)`, which is a
 * resisting force of about `LINEAR_DAMPING * mass * v` — a quarter of the
 * hatchback's engine force at its top speed, so leaving it out of the drag
 * calibration is the difference between hitting the spec'd top speed and
 * falling 20% short of it.
 */
const LINEAR_DAMPING = 0.06;

/**
 * Static friction between tyre and road, used only by the low-speed lock. It
 * caps the impulse the lock may spend in a step at `MU_STATIC * normal load`,
 * so the lock is always a force the tyres could actually provide rather than an
 * arbitrary velocity cancellation. Dry asphalt on a good tyre; a wet-road value
 * would sit near 0.6.
 */
const MU_STATIC = 0.9;

/**
 * Speed below which the stiction lock blends in, m/s. Broad enough to catch a
 * car creeping in traffic, so the blend from rolling to stuck happens over a
 * range of speeds rather than at one threshold.
 */
const LOCK_SPEED = 1.2;

/**
 * Share of the downforce that lands on the front aero centre. A touch behind
 * centre: more of it on the rear keeps the nose from washing out at speed.
 */
const DOWNFORCE_FRONT_SHARE = 0.45;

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
